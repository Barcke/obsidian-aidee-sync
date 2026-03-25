/**
 * 登录/验证码逻辑
 */

import { Notice } from "obsidian";
import { sendVerificationCode, login } from "./api";

export type AuthResult = { success: true; token: string } | { success: false; error: string };

/**
 * 发送验证码
 */
export async function sendCode(phone: string): Promise<boolean> {
  try {
    await sendVerificationCode(phone);
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    new Notice(`发送验证码失败: ${msg}`);
    return false;
  }
}

/**
 * 执行登录，返回 token 或错误信息
 */
export async function doLogin(
  phone: string,
  verificationCode: string
): Promise<AuthResult> {
  try {
    const token = await login(phone, verificationCode);
    return { success: true, token };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    new Notice(`登录失败: ${msg}`);
    return { success: false, error: msg };
  }
}
