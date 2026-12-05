import { useSyncExternalStore } from "react";

export const EXAM_TIMED_LOCK_EVENT = "luyen:exam-timed-lock-change";

let examTimedLocked = false;
const listeners = new Set<() => void>();

export function isExamTimedLocked(): boolean {
  return examTimedLocked;
}

export function setExamTimedLock(next: boolean): void {
  if (examTimedLocked === next) return;
  examTimedLocked = next;
  if (typeof document !== "undefined") {
    if (next) {
      document.documentElement.setAttribute("data-exam-timed-lock", "true");
    } else {
      document.documentElement.removeAttribute("data-exam-timed-lock");
    }
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(EXAM_TIMED_LOCK_EVENT, { detail: { locked: next } }),
    );
  }
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeExamTimedLock(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useExamTimedLock(): boolean {
  return useSyncExternalStore(
    subscribeExamTimedLock,
    isExamTimedLocked,
    isExamTimedLocked,
  );
}
