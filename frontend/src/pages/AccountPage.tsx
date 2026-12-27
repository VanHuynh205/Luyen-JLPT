import {
  AuthLoginError,
  LOGIN_ERROR,
  clearDeletedSession,
  deleteAccount,
  login,
  signInWithGoogle,
  supabase,
} from "@/adapters/auth/client";
import { getAuthRedirectUrl } from "@/adapters/auth/nativeAuth";
import { useAuth } from "@/adapters/auth/session";
import { db } from "@/adapters/local-store/db";
import { progressStore } from "@/adapters/local-store/progress";
import { syncLocalStudyReminder } from "@/adapters/native/localNotifications";
import {
  checkForNativeUpdate,
  openNativeReleasesPage,
  triggerNativeUpdateInstall,
  useNativeUpdateState,
} from "@/components/NativeUpdates";
import { ExtensionPackManagerCard } from "@/components/account/ExtensionPackManagerCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { FuriganaMode } from "@/core/exam/adaptiveRuby";
import {
  DEFAULT_REMINDER_CONFIG,
  type ReminderConfig,
  normalizeReminderConfig,
} from "@/core/notifications/reminder";
import { GUEST_OWNER } from "@/core/progress";
import {
  DAILY_GOAL_OPTIONS,
  DEFAULT_DAILY_GOAL,
} from "@/core/progress/activity";
import { useContent } from "@/hooks/useContent";
import { useFuriganaPreference } from "@/hooks/useFuriganaPreference";
import {
  type QualityPreference,
  useMotionPreference,
} from "@/hooks/useMotionPreference";
import { useDueSrsCount } from "@/hooks/useSrs";
import {
  type ThemePreference,
  useThemePreference,
} from "@/hooks/useThemePreference";
import { getCorridorGateById } from "@/scene/corridorMap";
import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import {
  Download,
  ExternalLink,
  Monitor,
  Moon,
  RefreshCw,
  Sun,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";

const ACCOUNT_GATE = getCorridorGateById("account");
/** Supabase Auth refuses a second email to the same address within a minute. */
const EMAIL_WAIT_SECONDS = 60;
const addressKey = (email: string) => email.trim().toLowerCase();
const isRateLimited = (error: { code?: string } | null) =>
  error?.code === "over_email_send_rate_limit" ||
  error?.code === "over_request_rate_limit";

type Mode = "login" | "signup" | "reset";
const modes: Record<Mode, string> = {
  login: "Đăng nhập",
  signup: "Đăng ký",
  reset: "Quên mật khẩu",
};

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  icon: typeof Sun;
}> = [
  { value: "light", label: "Sáng", icon: Sun },
  { value: "dark", label: "Tối (Sumi đêm)", icon: Moon },
  { value: "system", label: "Theo hệ thống", icon: Monitor },
];

const FURIGANA_OPTIONS: ReadonlyArray<{ value: FuriganaMode; label: string }> =
  [
    { value: "always", label: "Luôn hiện" },
    { value: "adaptive", label: "Thông minh" },
    { value: "off", label: "Ẩn" },
  ];

const QUALITY_OPTIONS: ReadonlyArray<{
  value: QualityPreference;
  label: string;
}> = [
  { value: "auto", label: "Tự động" },
  { value: "high", label: "Cao" },
  { value: "eco", label: "Tiết kiệm pin" },
  { value: "static2d", label: "Tĩnh 2D" },
];

function MotionSettingsCard() {
  const { level } = useContent();
  const { furiganaMode, setFuriganaMode } = useFuriganaPreference(level);
  const {
    setPreference,
    setQualityPreference,
    qualityPreference,
    mode,
    osReduced,
    webglSupported,
    lowPerf,
  } = useMotionPreference();
  const { preference: themePreference, setPreference: setThemePreference } =
    useThemePreference();
  const effectsEnabled = mode !== "reduced";

  const helperText =
    qualityPreference === "eco"
      ? "Đang dùng chế độ Tiết kiệm pin: tắt cảnh 3D, hiển thị ảnh nền 2D hành lang Torii và giữ chuyển cảnh nhẹ."
      : qualityPreference === "static2d"
        ? "Đang dùng chế độ Tĩnh 2D: hiển thị ảnh nền 2D hành lang Torii và tắt cảnh 3D."
        : osReduced && !effectsEnabled
          ? "Thiết bị đang bật Giảm chuyển động nên cảnh 3D tạm tắt. Bật công tắc để mở cảnh 3D ngay trong ứng dụng."
          : osReduced && effectsEnabled
            ? "Đang bật cảnh 3D theo lựa chọn của bạn (bỏ qua Giảm chuyển động của thiết bị)."
            : !effectsEnabled
              ? "Đã tắt chuyển động 3D; lật thẻ chuyển sang mờ dần nhẹ nhàng."
              : webglSupported === false || lowPerf
                ? "Thiết bị đang dùng ảnh tĩnh thay cho cảnh 3D để đảm bảo mượt mà."
                : "Hiển thị hành lang 3D 10 cổng Torii, lật thẻ và chuyển cảnh mượt.";

  return (
    <section
      aria-labelledby="account-motion-title"
      className="rounded-xl border bg-card p-5 shadow-subtle"
    >
      <h2
        id="account-motion-title"
        className="font-display text-xl font-semibold"
      >
        Giao diện &amp; hiệu ứng
      </h2>
      <fieldset className="mt-4 space-y-2.5 border-0 p-0">
        <legend className="text-sm font-medium text-foreground">
          Chế độ màu
        </legend>
        <p className="text-xs text-muted-foreground">
          Chọn nền giấy Washi sáng hoặc mực đêm Sumi dịu mắt.
        </p>
        <div className="flex flex-wrap gap-2">
          {THEME_OPTIONS.map((option) => {
            const Icon = option.icon;
            const selected = themePreference === option.value;
            return (
              <Button
                key={option.value}
                type="button"
                variant={selected ? "default" : "outline"}
                aria-pressed={selected}
                data-ocid={`account.theme.${option.value}.button`}
                className="min-h-11 min-w-11 sm:min-h-11"
                onClick={() => setThemePreference(option.value)}
              >
                <Icon className="size-4" aria-hidden="true" />
                {option.label}
              </Button>
            );
          })}
        </div>
      </fieldset>
      <fieldset className="mt-4 space-y-2.5 border-t pt-4">
        <legend className="text-sm font-medium text-foreground">
          Chế độ Furigana ({level.toUpperCase()})
        </legend>
        <p className="text-xs text-muted-foreground">
          Chế độ Thông minh tự ẩn phiên âm của chữ Kanji và từ vựng bạn đã ôn
          vững trên FSRS (chạm để xem lại khi cần).
        </p>
        <div className="flex flex-wrap gap-2">
          {FURIGANA_OPTIONS.map((option) => (
            <Button
              key={option.value}
              type="button"
              variant={furiganaMode === option.value ? "default" : "outline"}
              aria-pressed={furiganaMode === option.value}
              data-ocid={`account.furigana.${option.value}.button`}
              className="min-h-11 min-w-11"
              onClick={() => setFuriganaMode(option.value)}
            >
              {option.label}
            </Button>
          ))}
        </div>
      </fieldset>
      <div className="mt-4 flex min-h-11 items-center justify-between gap-4 border-t pt-4">
        <div className="min-w-0 space-y-1">
          <Label
            htmlFor="account-motion-switch"
            className="cursor-pointer text-sm font-medium text-foreground"
          >
            Hiệu ứng 3D và chuyển động
          </Label>
          <p className="text-xs text-muted-foreground">{helperText}</p>
        </div>
        <Switch
          id="account-motion-switch"
          data-ocid="account.motion.switch"
          checked={effectsEnabled}
          onCheckedChange={(checked) => {
            setPreference(checked ? "full" : "reduced");
            if (checked && qualityPreference === "static2d") {
              setQualityPreference("auto");
            }
          }}
        />
      </div>
      <fieldset className="mt-4 space-y-2.5 border-t pt-4">
        <legend className="text-sm font-medium text-foreground">
          Chất lượng cảnh 3D
        </legend>
        <p className="text-xs text-muted-foreground">
          Tự động và Cao hiển thị hành lang 3D. Tiết kiệm pin tắt cảnh 3D và
          dùng ảnh nền 2D hành lang Torii để giảm hao pin (vẫn giữ chuyển cảnh
          nhẹ). Tĩnh 2D dùng ảnh nền 2D tĩnh.
        </p>
        <div className="flex flex-wrap gap-2">
          {QUALITY_OPTIONS.map((option) => (
            <Button
              key={option.value}
              type="button"
              variant={
                qualityPreference === option.value ? "default" : "outline"
              }
              aria-pressed={qualityPreference === option.value}
              data-ocid={`account.quality.${option.value}.button`}
              className="min-h-11 min-w-11"
              onClick={() => {
                setQualityPreference(option.value);
                if (
                  (option.value === "auto" || option.value === "high") &&
                  !effectsEnabled
                ) {
                  setPreference("full");
                }
              }}
            >
              {option.label}
            </Button>
          ))}
        </div>
      </fieldset>
    </section>
  );
}

export default function AccountPage() {
  const {
    session,
    authReady,
    waitForAuthReady,
    recovering,
    callbackError,
    clearCallbackError,
    finishRecovery,
  } = useAuth();
  const ready = authReady !== false;
  const [mode, setMode] = useState<Mode>("login");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [deletedOwner, setDeletedOwner] = useState<string | null>(null);
  const [changePassword, setChangePassword] = useState(false);
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState({ to: "", wait: 0 });
  useEffect(() => {
    if (sent.wait === 0) return;
    const timer = setTimeout(
      () => setSent({ to: sent.to, wait: sent.wait - 1 }),
      1_000,
    );
    return () => clearTimeout(timer);
  }, [sent]);
  const emailWait =
    mode !== "login" && addressKey(email) === sent.to ? sent.wait : 0;
  const callback = getAuthRedirectUrl(window.location.origin);

  async function run(
    action: () => Promise<void>,
    failure = "Không thực hiện được. Vui lòng thử lại.",
  ) {
    if (!supabase || busy) return;
    setBusy(true);
    setNotice("");
    clearCallbackError();
    try {
      await action();
    } catch (error) {
      setNotice(error instanceof AuthLoginError ? error.message : failure);
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const client = supabase;
    if (!client) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const field = (name: string) => String(data.get(name) ?? "");
    const startEmailWait = () =>
      setSent({ to: addressKey(field("email")), wait: EMAIL_WAIT_SECONDS });
    const holdEmail = () => {
      startEmailWait();
      setNotice("Có quá nhiều yêu cầu. Vui lòng thử lại sau.");
    };
    void run(
      async () => {
        if (session) {
          const { error } = await client.auth.updateUser({
            password: field("password"),
          });
          if (error) throw error;
          finishRecovery();
          setChangePassword(false);
          setNotice("Đã cập nhật mật khẩu.");
        } else if (mode === "login") {
          await login(field("identifier"), field("password"));
        } else if (mode === "signup") {
          const { error } = await client.auth.signUp({
            email: field("email").trim(),
            password: field("password"),
            options: {
              data: { username: field("username").trim().toLowerCase() },
              emailRedirectTo: callback,
            },
          });
          if (isRateLimited(error)) {
            holdEmail();
            return;
          }
          if (error) throw error;
          startEmailWait();
          setNotice(
            isTauri()
              ? "Mở liên kết xác nhận trên thiết bị này rồi chọn mở bằng Luyện JLPT."
              : "Hãy mở thư xác nhận trên trình duyệt này để hoàn tất đăng ký.",
          );
        } else {
          const { error } = await client.auth.resetPasswordForEmail(
            field("email").trim(),
            { redirectTo: callback },
          );
          if (isRateLimited(error)) {
            holdEmail();
            return;
          }
          if (error) throw error;
          startEmailWait();
          setNotice(
            isTauri()
              ? "Nếu email có tài khoản, bạn sẽ nhận được thư đặt lại mật khẩu. Hãy mở liên kết trên thiết bị này."
              : "Nếu email có tài khoản, bạn sẽ nhận được thư đặt lại mật khẩu.",
          );
        }
        form.reset();
        setEmail("");
      },
      !session && mode === "login"
        ? LOGIN_ERROR
        : mode === "signup"
          ? "Không đăng ký được. Kiểm tra thông tin hoặc chọn tên đăng nhập khác."
          : undefined,
    );
  }

  return (
    <section
      data-ocid="account.page"
      className="mx-auto max-w-xl space-y-6 px-4 py-12 md:py-14"
    >
      <header
        data-ocid="account.header"
        className="washi-header-panel space-y-2 rounded-2xl border p-5 shadow-subtle"
      >
        <p
          data-ocid="account.gate.badge"
          className="washi-floating-badge inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold"
        >
          <span>Cổng {ACCOUNT_GATE.number}</span>
          <span aria-hidden="true" className="opacity-65">
            ·
          </span>
          <span className="font-jp" lang="ja">
            {ACCOUNT_GATE.hengaku}
          </span>
          <span aria-hidden="true" className="opacity-65">
            ·
          </span>
          <span>{ACCOUNT_GATE.labelVi}</span>
        </p>
        <h1 className="font-display text-3xl font-semibold text-foreground">
          Tài khoản &amp; Cài đặt
        </h1>
        <p className="text-sm text-muted-foreground">
          Quản lý tài khoản đồng bộ tiến độ và tùy chỉnh giao diện, Furigana,
          mục tiêu học mỗi ngày.
        </p>
      </header>
      {(notice || callbackError) && (
        <output className="washi-surface block rounded-lg border border-border bg-card px-4 py-3 text-sm text-foreground shadow-subtle">
          {notice || callbackError}
        </output>
      )}
      {!supabase ? (
        <p className="rounded-xl border bg-card p-5 text-sm text-muted-foreground shadow-subtle">
          Bạn có thể học và lưu tiến độ trên máy. Bản này chưa cấu hình dịch vụ
          tài khoản.
        </p>
      ) : session ? (
        <div className="space-y-4 rounded-xl border bg-card p-5 shadow-subtle">
          <p>
            Đã đăng nhập: <strong>{session.user.email}</strong>
          </p>
          <p className="text-sm text-muted-foreground">
            {session.user.email_confirmed_at
              ? "Tiến độ lưu trên máy và tự đồng bộ khi có mạng."
              : "Hãy xác nhận email để đồng bộ tiến độ."}
          </p>
          {recovering || changePassword ? (
            <form onSubmit={submit} className="grid gap-3">
              <label
                htmlFor="auth-password"
                className="flex flex-col gap-1.5 text-sm font-medium text-foreground"
              >
                Mật khẩu mới
                <Input
                  id="auth-password"
                  required
                  type="password"
                  name="password"
                  minLength={8}
                  autoComplete="new-password"
                />
              </label>
              <Button disabled={busy}>Lưu mật khẩu mới</Button>
            </form>
          ) : (
            <Button variant="outline" onClick={() => setChangePassword(true)}>
              Đổi mật khẩu
            </Button>
          )}
          <div>
            <Button
              disabled={busy}
              variant="outline"
              onClick={() =>
                void run(async () => {
                  const { error } = await supabase!.auth.signOut({
                    scope: "local",
                  });
                  if (error) throw error;
                })
              }
            >
              Đăng xuất
            </Button>
          </div>
          {confirmDelete === session.user.id ? (
            <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4">
              <p className="text-sm">
                Bạn sẽ mất tài khoản và toàn bộ tiến độ đã lưu. Không thể hoàn
                tác.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={busy}
                  variant="destructive"
                  onClick={() =>
                    void run(async () => {
                      if (deletedOwner !== confirmDelete) {
                        await deleteAccount(confirmDelete);
                        setDeletedOwner(confirmDelete);
                      }
                      await progressStore.purgeOwner(confirmDelete);
                      await clearDeletedSession(confirmDelete);
                      window.location.reload();
                    })
                  }
                >
                  Xác nhận xoá vĩnh viễn
                </Button>
                <Button
                  disabled={busy}
                  variant="outline"
                  onClick={() => setConfirmDelete(null)}
                >
                  Huỷ
                </Button>
              </div>
            </div>
          ) : (
            <Button
              disabled={busy}
              variant="destructive"
              onClick={() => setConfirmDelete(session.user.id)}
            >
              Xoá tài khoản
            </Button>
          )}
        </div>
      ) : (
        <>
          <div className="washi-control-bar flex flex-wrap gap-2 rounded-xl border p-2 shadow-subtle">
            {(Object.keys(modes) as Mode[]).map((option) => (
              <Button
                type="button"
                key={option}
                variant={mode === option ? "default" : "outline"}
                aria-pressed={mode === option}
                disabled={busy}
                onClick={() => {
                  setNotice("");
                  clearCallbackError();
                  setMode(option);
                  setEmail("");
                }}
              >
                {modes[option]}
              </Button>
            ))}
          </div>
          <form
            key={mode}
            onSubmit={submit}
            className="grid gap-4 rounded-xl border bg-card p-5 shadow-subtle"
          >
            {mode === "login" ? (
              <label
                htmlFor="auth-identifier"
                className="flex flex-col gap-1.5 text-sm font-medium text-foreground"
              >
                Email hoặc tên đăng nhập
                <Input
                  id="auth-identifier"
                  required
                  name="identifier"
                  autoComplete="username"
                  maxLength={254}
                />
              </label>
            ) : (
              <label
                htmlFor="auth-email"
                className="flex flex-col gap-1.5 text-sm font-medium text-foreground"
              >
                Email
                <Input
                  id="auth-email"
                  required
                  type="email"
                  name="email"
                  autoComplete="email"
                  maxLength={254}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </label>
            )}
            {mode === "signup" && (
              <label
                htmlFor="auth-username"
                className="flex flex-col gap-1.5 text-sm font-medium text-foreground"
              >
                Tên đăng nhập (3–32 chữ, số, dấu gạch dưới)
                <Input
                  id="auth-username"
                  required
                  name="username"
                  autoComplete="username"
                  pattern="[a-zA-Z0-9_]{3,32}"
                  maxLength={32}
                />
              </label>
            )}
            {mode !== "reset" && (
              <label
                htmlFor="auth-password"
                className="flex flex-col gap-1.5 text-sm font-medium text-foreground"
              >
                Mật khẩu
                <Input
                  id="auth-password"
                  required
                  name="password"
                  type="password"
                  minLength={mode === "signup" ? 8 : 1}
                  autoComplete={
                    mode === "signup" ? "new-password" : "current-password"
                  }
                />
              </label>
            )}
            <Button disabled={busy || emailWait > 0}>
              {emailWait > 0
                ? `Gửi lại sau ${emailWait} giây`
                : mode === "reset"
                  ? "Gửi liên kết"
                  : mode === "signup"
                    ? "Tạo tài khoản"
                    : "Vào tài khoản"}
            </Button>
          </form>
          <Button
            disabled={busy}
            variant="outline"
            className="bg-card"
            onClick={() => void run(signInWithGoogle)}
          >
            Tiếp tục với Google
          </Button>
        </>
      )}

      <StudyGoalSettingsCard
        owner={session?.user.id ?? GUEST_OWNER}
        authReady={ready}
        waitForAuthReady={waitForAuthReady}
      />
      <StudyReminderSettingsCard />
      <QuickLookupSettingsCard />
      <MotionSettingsCard />
      <ExtensionPackManagerCard />
      {isTauri() && <AppVersionCard />}
    </section>
  );
}

function StudyReminderSettingsCard() {
  const { level } = useContent();
  const { data: dueCount } = useDueSrsCount("vocab");
  const native = isTauri();
  const [config, setConfig] = useState<ReminderConfig>(DEFAULT_REMINDER_CONFIG);
  const [statusMessage, setStatusMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void db.settings
      .get("reminderConfig")
      .then((row) => {
        if (!active) return;
        setConfig(normalizeReminderConfig(row?.value));
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const applyConfig = async (next: ReminderConfig) => {
    setBusy(true);
    setStatusMessage("");
    try {
      const result = await syncLocalStudyReminder(next, dueCount, level);
      if (!result.ok && result.reason === "permission-denied") {
        const disabled = { ...next, enabled: false };
        setConfig(disabled);
        await db.settings
          .put({ key: "reminderConfig", value: disabled })
          .catch(() => undefined);
        setStatusMessage(
          "Thiết bị chưa cấp quyền thông báo. Hãy bật lại quyền thông báo cho Luyện JLPT trong Cài đặt hệ thống.",
        );
        return;
      }
      setConfig(next);
      await db.settings
        .put({ key: "reminderConfig", value: next })
        .catch(() => undefined);
      if (next.enabled) {
        const hh = String(next.hour).padStart(2, "0");
        const mm = String(next.minute).padStart(2, "0");
        setStatusMessage(`Đã đặt nhắc học cục bộ lúc ${hh}:${mm} mỗi ngày.`);
      }
    } finally {
      setBusy(false);
    }
  };

  const timeValue = `${String(config.hour).padStart(2, "0")}:${String(config.minute).padStart(2, "0")}`;

  return (
    <section
      aria-labelledby="account-reminder-title"
      data-ocid="account.reminder.card"
      className="rounded-xl border bg-card p-5 shadow-subtle"
    >
      <h2
        id="account-reminder-title"
        className="font-display text-xl font-semibold"
      >
        Nhắc học hằng ngày
      </h2>
      {native ? (
        <div className="mt-3 space-y-4">
          <div className="flex min-h-11 items-center justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <Label
                htmlFor="account-reminder-switch"
                className="cursor-pointer text-sm font-medium text-foreground"
              >
                Bật thông báo nhắc ôn FSRS trên thiết bị
              </Label>
              <p className="text-xs text-muted-foreground">
                Hoạt động hoàn toàn ngoại tuyến, không hiển thị thông tin cá
                nhân trên màn hình khóa.
              </p>
            </div>
            <Switch
              id="account-reminder-switch"
              data-ocid="account.reminder.switch"
              checked={config.enabled}
              disabled={busy}
              onCheckedChange={(checked) =>
                void applyConfig({ ...config, enabled: checked })
              }
            />
          </div>
          <div className="flex items-center justify-between gap-4 border-t pt-3">
            <Label
              htmlFor="account-reminder-time"
              className="text-sm font-medium text-foreground"
            >
              Giờ nhắc học
            </Label>
            <Input
              id="account-reminder-time"
              type="time"
              data-ocid="account.reminder.time_input"
              value={timeValue}
              disabled={busy}
              className="h-11 w-32 font-mono"
              onChange={(e) => {
                const [h, m] = e.target.value.split(":").map(Number);
                if (Number.isInteger(h) && Number.isInteger(m)) {
                  void applyConfig({ ...config, hour: h, minute: m });
                }
              }}
            />
          </div>
          {statusMessage && (
            <output
              data-ocid="account.reminder.status"
              className="block text-xs text-muted-foreground"
            >
              {statusMessage}
            </output>
          )}
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">
          Tính năng nhắc học cục bộ trên thiết bị có sẵn trên ứng dụng Desktop
          Windows và Android.
        </p>
      )}
    </section>
  );
}

function StudyGoalSettingsCard({
  owner,
  authReady,
  waitForAuthReady,
}: {
  owner: string;
  authReady: boolean;
  waitForAuthReady: () => Promise<string>;
}) {
  const [goal, setGoal] = useState<number>(DEFAULT_DAILY_GOAL);

  useEffect(() => {
    if (!authReady) return;
    let active = true;
    void db.settings
      .get(`dailyGoal:${owner}`)
      .then((row) => {
        if (!active) return;
        const val = row?.value;
        setGoal(
          typeof val === "number" && Number.isInteger(val) && val > 0
            ? val
            : DEFAULT_DAILY_GOAL,
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [owner, authReady]);

  const selectGoal = (next: number) => {
    setGoal(next);
    void (async () => {
      const settledOwner = authReady ? owner : await waitForAuthReady();
      await db.settings.put({
        key: `dailyGoal:${settledOwner}`,
        value: next,
      });
    })().catch(() => undefined);
  };

  return (
    <section
      aria-labelledby="account-daily-goal-title"
      data-ocid="account.daily_goal.card"
      className="rounded-xl border bg-card p-5 shadow-subtle"
    >
      <h2
        id="account-daily-goal-title"
        className="font-display text-xl font-semibold"
      >
        Mục tiêu học mỗi ngày
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Số lượt ôn thẻ và bài tập mục tiêu mỗi ngày trên trang Tiến độ.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {DAILY_GOAL_OPTIONS.map((option) => (
          <Button
            key={option}
            type="button"
            variant={goal === option ? "default" : "outline"}
            aria-pressed={goal === option}
            disabled={!authReady}
            data-ocid={`account.daily_goal.${option}.button`}
            className="min-h-11 min-w-16 tabular-nums"
            onClick={() => selectGoal(option)}
          >
            {option} lượt
          </Button>
        ))}
      </div>
    </section>
  );
}

function AppVersionCard() {
  const [version, setVersion] = useState<string>("");
  const [checking, setChecking] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const updateState = useNativeUpdateState();

  useEffect(() => {
    let active = true;
    void getVersion()
      .then((value) => {
        if (active) setVersion(value);
      })
      .catch(() => {
        if (active) setVersion("");
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleCheckUpdate() {
    if (checking) return;
    setChecking(true);
    setStatusMessage("");
    try {
      const status = await checkForNativeUpdate();
      if (status === "available") {
        setStatusMessage("Đã tìm thấy bản cập nhật mới.");
      } else if (status === "incompatible") {
        setStatusMessage(
          "Đã có bản cập nhật mới nhưng cần tải trực tiếp từ trang phát hành.",
        );
      } else if (status === "up-to-date") {
        setStatusMessage("Ứng dụng đang ở phiên bản mới nhất.");
      } else if (status === "offline") {
        setStatusMessage("Cần kết nối mạng để kiểm tra cập nhật.");
      } else if (status === "unsupported") {
        setStatusMessage(
          "Nền tảng hiện tại không hỗ trợ kiểm tra cập nhật trong ứng dụng.",
        );
      } else {
        setStatusMessage(
          "Không kiểm tra được cập nhật lúc này. Hãy thử lại sau hoặc mở trang tải.",
        );
      }
    } finally {
      setChecking(false);
    }
  }

  const installLabel = updateState.installing
    ? "Đang tải & cài đặt..."
    : updateState.platform === "android"
      ? `Tải & cài đặt v${updateState.availableVersion}`
      : `Cài cập nhật v${updateState.availableVersion}`;

  const displayedStatusMessage =
    updateState.status === "available" && updateState.availableVersion
      ? "Đã tìm thấy bản cập nhật mới."
      : statusMessage;

  return (
    <section
      aria-labelledby="account-version-title"
      data-ocid="account.version.card"
      className="rounded-xl border bg-card p-5 shadow-subtle"
    >
      <h2
        id="account-version-title"
        className="font-display text-xl font-semibold"
      >
        Phiên bản &amp; Cập nhật
      </h2>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Phiên bản hiện tại:{" "}
          <strong className="font-mono text-foreground">
            {version ? `v${version}` : "..."}
          </strong>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {updateState.status === "available" &&
            updateState.availableVersion && (
              <Button
                type="button"
                disabled={updateState.installing}
                data-ocid="account.version.install_button"
                className="min-h-11"
                onClick={() => void triggerNativeUpdateInstall()}
              >
                <Download className="size-4" aria-hidden="true" />
                {installLabel}
              </Button>
            )}
          {(updateState.status === "error" ||
            updateState.status === "incompatible") && (
            <Button
              type="button"
              variant="outline"
              data-ocid="account.version.releases_button"
              className="min-h-11"
              onClick={() => void openNativeReleasesPage()}
            >
              <ExternalLink className="size-4" aria-hidden="true" />
              Mở trang tải
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={checking}
            data-ocid="account.version.check_button"
            className="min-h-11"
            onClick={() => void handleCheckUpdate()}
          >
            <RefreshCw
              className={`size-4 ${checking ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            {checking ? "Đang kiểm tra..." : "Kiểm tra cập nhật"}
          </Button>
        </div>
      </div>
      {displayedStatusMessage && (
        <output className="mt-3 block text-xs text-muted-foreground">
          {displayedStatusMessage}
        </output>
      )}
    </section>
  );
}

function QuickLookupSettingsCard() {
  const [readClipboard, setReadClipboard] = useState(false);

  useEffect(() => {
    let active = true;
    void db.settings
      .get("quickLookupReadClipboard")
      .then((row) => {
        if (active) setReadClipboard(row?.value === true);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const handleToggle = (checked: boolean) => {
    setReadClipboard(checked);
    void db.settings
      .put({ key: "quickLookupReadClipboard", value: checked })
      .catch(() => undefined);
  };

  return (
    <section
      aria-labelledby="account-quick-lookup-title"
      data-ocid="account.quick_lookup.card"
      className="rounded-xl border bg-card p-5 shadow-subtle"
    >
      <h2
        id="account-quick-lookup-title"
        className="font-display text-xl font-semibold"
      >
        Tra nhanh toàn hệ thống
      </h2>
      <div className="mt-3 flex min-h-11 items-center justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <Label
            htmlFor="account-quick-lookup-clipboard-switch"
            className="cursor-pointer text-sm font-medium text-foreground"
          >
            Đọc clipboard khi mở Tra nhanh (Ctrl+Shift+J)
          </Label>
          <p className="text-xs text-muted-foreground">
            Tự điền từ vừa sao chép vào ô tra cứu khi nhấn Ctrl+Shift+J trên
            Desktop. Bỏ qua đường dẫn, token/JWT và không bao giờ lưu hay gửi
            nội dung clipboard ra ngoài.
          </p>
        </div>
        <Switch
          id="account-quick-lookup-clipboard-switch"
          data-ocid="account.quick_lookup.clipboard_switch"
          checked={readClipboard}
          onCheckedChange={handleToggle}
        />
      </div>
    </section>
  );
}
