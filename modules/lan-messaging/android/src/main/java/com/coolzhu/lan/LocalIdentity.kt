package com.coolzhu.lan

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal object Native {
    init { System.loadLibrary("coolzhu_lan_android") }
    external fun prepare(code: String): ByteArray?
    external fun describe(data: ByteArray): String
    external fun open(directory: String, data: ByteArray, online: Boolean): String
    external fun request(input: String): String
    external fun release()
}

internal fun result(raw: String): JSONObject {
    val response = JSONObject(raw)
    if (!response.getBoolean("ok")) throw LanException(response.optString("error", "无法完成请求"))
    response.optJSONArray("data")?.let { return JSONObject().put("items", it) }
    return response.optJSONObject("data") ?: JSONObject()
}
internal class LanException(message: String) : Exception(message)

// 私钥不进入 Compose、偏好、备份或日志。磁盘上只有由 Android Keystore 保护的身份包。
internal class LocalIdentity(context: Context) {
    private val root = context.noBackupFilesDir
    private val file = AtomicFile(File(root, "lan.identity"))
    private val alias = "com.coolzhu.lan.identity.v1"
    private fun key(create: Boolean): SecretKey {
        val vault = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (vault.containsAlias(alias)) return vault.getKey(alias, null) as SecretKey
        if (!create) throw LanException("设备密钥不可用，停止连接。请保留本机数据。")
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build()
        generator.init(spec)
        return generator.generateKey()
    }
    private fun exists() = file.baseFile.exists() || File(root, "lan.identity.bak").exists()
    fun save(data: ByteArray) {
        check(!exists() && !File(root, "messages.db").exists())
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        check(cipher.iv.size == 12)
        val wrapped = byteArrayOf(1) + cipher.iv + cipher.doFinal(data)
        val out = file.startWrite()
        try {
            out.write(wrapped)
            file.finishWrite(out)
        } catch (e: Exception) {
            file.failWrite(out)
            throw e
        }
    }
    fun open(online: Boolean): JSONObject? {
        Native.release()
        if (!exists()) {
            if (File(root, "messages.db").exists()) throw LanException("设备身份缺失，已保留原始消息库。")
            return null
        }
        val bytes = file.readFully()
        check(bytes.size in 30..16384 && bytes[0].toInt() == 1)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes, 1, 12))
        val identity = cipher.doFinal(bytes, 13, bytes.size - 13)
        return try { result(Native.open(root.absolutePath, identity, online)) }
        finally { identity.fill(0) }
    }
}
