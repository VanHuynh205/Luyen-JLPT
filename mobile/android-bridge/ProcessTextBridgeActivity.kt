package vn.luyenjlpt.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle

class ProcessTextBridgeActivity : Activity() {
    companion object {
        private const val MAX_QUERY_CODE_POINTS = 120
        private val CONTROL_CHARS = Regex("[\\u0000-\\u001F\\u007F]")
        private val WHITESPACE = Regex("\\s+")
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        try {
            if (intent?.type != "text/plain") return
            val clean = extractSanitizedQuery(intent) ?: return
            val encoded = Uri.encode(clean)
            val lookupIntent = Intent(
                Intent.ACTION_VIEW,
                Uri.parse("luyenjlpt://lookup?q=$encoded")
            )
                .setPackage(packageName)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            startActivity(lookupIntent)
        } finally {
            finish()
        }
    }

    private fun extractSanitizedQuery(incoming: Intent?): String? {
        if (incoming == null || incoming.type != "text/plain") return null
        val raw = when (incoming.action) {
            Intent.ACTION_PROCESS_TEXT ->
                incoming.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString()
            Intent.ACTION_SEND ->
                incoming.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
            else -> null
        } ?: return null

        val normalized = CONTROL_CHARS.replace(raw, "")
            .let { WHITESPACE.replace(it, " ") }
            .trim()
        if (normalized.isEmpty()) return null

        val truncated = if (normalized.codePointCount(0, normalized.length) > MAX_QUERY_CODE_POINTS) {
            val endIndex = normalized.offsetByCodePoints(0, MAX_QUERY_CODE_POINTS)
            normalized.substring(0, endIndex).trim()
        } else {
            normalized
        }
        return truncated.ifEmpty { null }
    }
}
