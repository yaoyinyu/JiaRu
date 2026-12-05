"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { AuthResponseError, readAuthResponse } from "@/lib/auth/client-response";
import { NeuToggle } from "@/components/NeuToggle";
import { ProfileEditor, ProfileSkeleton } from "@/components/ProfileEditor";
import { ThemeSettings } from "@/components/ThemeSettings";
import type { ProfileUser } from "@/lib/profile/profile";

type MeResponse = {
  user: ProfileUser;
  identities: Array<{ provider: "phone" | "email" | "wechat" | "github"; identifier: string; lastUsedAt: number }>;
  consent: { improvementEnabled: boolean; agreementVersion: string | null };
};

type LoadState = "loading" | "ready" | "unauthorized" | "error";

const PROVIDER_LABEL: Record<string, string> = {
  phone: "手机号",
  email: "邮箱",
  wechat: "微信",
  github: "GitHub",
};

const IMPROVEMENT_KEY = "jiaru-improvement-program";

/**
 * /account 账号中心（登录后可访问）
 * 个人资料查看与编辑（头像/昵称/简介/联系方式）、登录方式管理（§5.2）、
 * 账号级改进计划偏好（§5.6）、退出登录。
 * 加载中显示骨架卡片；读取失败与未登录分开呈现，失败可原地重试。
 */
export default function AccountPage() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [improvementEnabled, setImprovementEnabled] = useState(true);

  // 绑定手机号
  const [bindPhone, setBindPhone] = useState("");
  const [bindCode, setBindCode] = useState("");
  const [bindDevCode, setBindDevCode] = useState<string | null>(null);
  const [bindCountdown, setBindCountdown] = useState(0);
  const [bindCaptchaId, setBindCaptchaId] = useState("");
  const [bindCaptchaUrl, setBindCaptchaUrl] = useState("");
  const [bindCaptchaInput, setBindCaptchaInput] = useState("");
  const [bindCaptchaVisible, setBindCaptchaVisible] = useState(false);
  const [binding, setBinding] = useState(false);

  /** 纯取数：不在请求过程中改状态，便于在 effect 中安全调用并统一落库到状态 */
  const fetchMe = useCallback(async (): Promise<
    { state: "ready"; payload: MeResponse } | { state: "unauthorized" } | { state: "error"; error: string }
  > => {
    try {
      const resp = await fetch("/api/me", { cache: "no-store" });
      if (resp.status === 401) return { state: "unauthorized" };
      const data = await readAuthResponse<{ user: MeResponse }>(resp);
      return { state: "ready", payload: data.user };
    } catch (err) {
      return { state: "error", error: err instanceof Error ? err.message : String(err) };
    }
  }, []);

  const applyLoadResult = useCallback(
    (result: Awaited<ReturnType<typeof fetchMe>>) => {
      if (result.state === "ready") {
        setMe(result.payload);
        setImprovementEnabled(result.payload.consent.improvementEnabled);
        setLoadState("ready");
        // 账号偏好同步写回设备 localStorage（§5.6）
        try {
          localStorage.setItem(IMPROVEMENT_KEY, result.payload.consent.improvementEnabled ? "on" : "off");
        } catch {
          // localStorage 不可用时忽略
        }
        return;
      }
      if (result.state === "unauthorized") {
        setMe(null);
        setLoadState("unauthorized");
        return;
      }
      setLoadError(result.error);
      setLoadState("error");
    },
    []
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await fetchMe();
      if (!cancelled) applyLoadResult(result);
    })();
    return () => {
      cancelled = true;
    };
  }, [applyLoadResult, fetchMe]);

  /** 加载失败后的原地重试：先回到骨架态再取数 */
  const retryLoad = async () => {
    setLoadState("loading");
    setLoadError("");
    setNotice("");
    applyLoadResult(await fetchMe());
  };

  const handleProfileSaved = (updated: ProfileUser) => {
    setMe((prev) => (prev ? { ...prev, user: updated } : prev));
  };

  const handleToggleImprovement = async (enabled: boolean) => {
    setImprovementEnabled(enabled);
    setNotice("");
    try {
      const resp = await fetch("/api/me/improvement", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      if (!resp.ok) {
        const data = await resp.json().catch(() => null);
        throw new Error(data?.error || "设置失败");
      }
      if (typeof window !== "undefined") {
        try {
          localStorage.setItem(IMPROVEMENT_KEY, enabled ? "on" : "off");
        } catch {
          // ignore
        }
      }
      setNotice(enabled ? "已开启「用户改进计划」" : "已关闭「用户改进计划」，停止为产品改进收集数据");
    } catch (err) {
      setImprovementEnabled(!enabled);
      setNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUnbind = async (provider: string) => {
    if (!me) return;
    if (me.identities.length <= 1) {
      setNotice("至少需要保留一种登录方式");
      return;
    }
    if (!window.confirm(`确定解绑「${PROVIDER_LABEL[provider] ?? provider}」登录方式吗？`)) return;
    setNotice("");
    try {
      const resp = await fetch(`/api/me/identities/${provider}`, { method: "DELETE" });
      const data = await readAuthResponse<{ identities: MeResponse["identities"] }>(resp);
      setMe((prev) => (prev ? { ...prev, identities: data.identities } : prev));
      setNotice("已解绑");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handleLogout = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.push("/");
      router.refresh();
    }
  };

  // ── 绑定手机号（微信新用户合规补绑，§5.1）──
  const fetchBindCaptcha = useCallback(async () => {
    setBindCaptchaInput("");
    try {
      const resp = await fetch("/api/auth/captcha");
      const data = await readAuthResponse<{ id: string; dataUrl: string }>(resp);
      if (!data.id || !data.dataUrl) throw new Error("人机验证加载失败");
      setBindCaptchaId(data.id);
      setBindCaptchaUrl(data.dataUrl);
      setBindCaptchaVisible(true);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleRequestBindCode = async () => {
    if (binding || bindCountdown > 0) return;
    if (!/^1[3-9]\d{9}$/.test(bindPhone)) {
      setNotice("请输入正确的手机号");
      return;
    }
    if (!bindCaptchaVisible) {
      setNotice("");
      await fetchBindCaptcha();
      return;
    }
    if (!bindCaptchaInput.trim()) {
      setNotice("请先输入图形验证码");
      return;
    }
    setNotice("");
    try {
      const resp = await fetch("/api/auth/request-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: bindPhone, captchaId: bindCaptchaId, captchaAnswer: bindCaptchaInput }),
      });
      const data = await readAuthResponse<{ devCode?: string }>(resp);
      if (data?.devCode) setBindDevCode(data.devCode as string);
      setBindCaptchaVisible(false);
      setBindCountdown(60);
      const timer = setInterval(() => {
        setBindCountdown((c) => {
          if (c <= 1) {
            clearInterval(timer);
            return 0;
          }
          return c - 1;
        });
      }, 1000);
    } catch (err) {
      if (err instanceof AuthResponseError && err.status === 400 && err.message.includes("人机验证")) {
        await fetchBindCaptcha();
      }
      setNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBindPhone = async () => {
    if (binding || !/^1[3-9]\d{9}$/.test(bindPhone) || !/^\d{6}$/.test(bindCode)) {
      setNotice("请输入正确的手机号和 6 位验证码");
      return;
    }
    setBinding(true);
    setNotice("");
    try {
      const resp = await fetch("/api/auth/bind-phone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: bindPhone, code: bindCode }),
      });
      const data = await readAuthResponse<{ user: MeResponse }>(resp);
      setMe(data.user);
      setNotice("手机号绑定成功");
      setBindPhone("");
      setBindCode("");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setBinding(false);
    }
  };

  const cardCls =
    "rounded-3xl border border-pink-100 bg-[var(--surface)] p-6 shadow-[var(--neu-out-md)]";
  const metaValue = "font-medium text-[var(--ink)] break-all";

  if (loadState === "loading") {
    return (
      <AppShell eyebrow="会员中心" title="账号中心" description="管理资料、登录方式与本地偏好；云端同步暂未开放。">
        <div className="mx-auto grid w-full max-w-2xl gap-5" aria-busy="true">
          <ProfileSkeleton />
          <ThemeSettings />
          <section className={`${cardCls} animate-pulse`} aria-hidden>
            <span className="block h-4 w-24 rounded-full bg-pink-100/80" />
            <span className="mt-4 block h-3 w-2/3 rounded-full bg-pink-50" />
            <span className="mt-2 block h-3 w-1/2 rounded-full bg-pink-50" />
          </section>
          <p className="text-center text-xs text-[var(--muted)]">正在读取账号信息…</p>
        </div>
      </AppShell>
    );
  }

  if (loadState === "error") {
    return (
      <AppShell eyebrow="会员中心" title="账号中心" description="账号信息暂时无法读取">
        <div className={`${cardCls} mx-auto max-w-md text-center`} role="alert">
          <p className="text-[15px] font-semibold text-[var(--ink)]">账号信息加载失败</p>
          <p className="mt-2 text-sm leading-relaxed text-[var(--muted)]">
            {loadError || "网络不稳定或服务暂时不可用，请稍后重试。"}
          </p>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={() => void retryLoad()}
              className="rounded-xl bg-[var(--coral)] px-6 py-2.5 text-sm font-semibold text-[var(--button-text)] shadow-[var(--neu-out-sm)] transition hover:opacity-90"
            >
              重新加载
            </button>
            <Link
              href="/"
              className="rounded-xl border border-pink-200 bg-[var(--surface)] px-6 py-2.5 text-sm font-medium text-[var(--muted)] transition hover:bg-[var(--surface)]"
            >
              返回首页
            </Link>
          </div>
        </div>
        <ThemeSettings />
      </AppShell>
    );
  }

  if (loadState === "unauthorized" || !me) {
    return (
      <AppShell eyebrow="会员中心" title="账号中心" description="管理资料、登录方式与本地偏好；云端同步暂未开放。">
        <div className={`${cardCls} mx-auto max-w-md text-center`}>
          <p className="mb-4 text-[15px] text-[var(--muted)]">你还没有登录</p>
          <Link
            href="/login"
            className="inline-block rounded-xl bg-[var(--coral)] px-8 py-3 text-[15px] font-semibold text-[var(--button-text)] shadow-[var(--neu-out-sm)] transition hover:opacity-90"
          >
            去登录 / 注册
          </Link>
          <p className="mt-4 text-xs text-[var(--muted)]">不登录也能继续使用试色、AI 生图与 AR 试戴</p>
        </div>
        <ThemeSettings />
      </AppShell>
    );
  }

  return (
    <AppShell eyebrow="会员中心" title="账号中心" description={`你好，${me.user.nickname}！管理资料与登录方式。`}>
      {/* 提示条平滑展开槽：置于下方 gap 网格之外，收起时零占位；grid-rows 0fr/1fr 过渡（同 NailAnalysisForm）消除提示增删把内容生硬推移的位移 */}
      <div
        className={`mx-auto grid w-full max-w-2xl transition-[grid-template-rows,margin-bottom,opacity,visibility] duration-300 ease-[cubic-bezier(.4,0,.2,1)] motion-reduce:transition-none ${
          notice ? "mb-5 grid-rows-[1fr] visible opacity-100" : "mb-0 grid-rows-[0fr] invisible opacity-0"
        }`}
      >
        <div className="overflow-hidden">
          {notice && (
            <p role="status" aria-live="polite" className="rounded-xl border border-pink-100 bg-pink-50/80 px-4 py-2.5 text-sm text-[var(--coral-text)]">
              {notice}
            </p>
          )}
        </div>
      </div>
      <div className="mx-auto grid w-full max-w-2xl gap-5">

        <ThemeSettings />

        {/* 个人资料：查看 / 编辑（头像、昵称、简介、公开联系方式） */}
        <ProfileEditor user={me.user} onSaved={handleProfileSaved} />

        {/* 账号信息（只读） */}
        <section className={cardCls}>
          <h2 className="mb-4 text-base font-semibold text-[var(--ink)]">账号信息</h2>
          <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="mb-0.5 text-xs text-[var(--muted)]">手机号</dt>
              <dd className={metaValue}>{me.user.phone ?? "未绑定"}</dd>
            </div>
            <div>
              <dt className="mb-0.5 text-xs text-[var(--muted)]">邮箱</dt>
              <dd className={metaValue}>{me.user.email ?? "未绑定"}</dd>
            </div>
            <div>
              <dt className="mb-0.5 text-xs text-[var(--muted)]">注册时间</dt>
              <dd className={metaValue}>{new Date(me.user.createdAt).toLocaleDateString("zh-CN")}</dd>
            </div>
            <div>
              <dt className="mb-0.5 text-xs text-[var(--muted)]">账号状态</dt>
              <dd className={metaValue}>{me.user.status === "active" ? "正常" : me.user.status}</dd>
            </div>
          </dl>
        </section>

        {/* 绑定手机号（微信新用户合规补绑，§5.1） */}
        {!me.user.phone && (
          <section className={`${cardCls} border-amber-200`}>
            <h2 className="mb-1 text-base font-semibold text-[var(--ink)]">绑定手机号</h2>
            <p className="mb-4 text-xs leading-relaxed text-[var(--muted)]">
              绑定后可用手机号登录，也是找回账号的重要凭证（合规要求）。
            </p>
            <div className="space-y-3">
              <input
                type="tel"
                value={bindPhone}
                onChange={(e) => setBindPhone(e.target.value)}
                placeholder="11 位手机号"
                inputMode="numeric"
                className="w-full rounded-xl border border-pink-200 bg-[var(--surface)] px-3 py-2.5 text-sm outline-none transition focus:border-pink-400"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  value={bindCode}
                  onChange={(e) => setBindCode(e.target.value)}
                  placeholder="6 位验证码"
                  inputMode="numeric"
                  maxLength={6}
                  className="min-w-0 flex-1 rounded-xl border border-pink-200 bg-[var(--surface)] px-3 py-2.5 text-sm outline-none transition focus:border-pink-400"
                />
                <button
                  type="button"
                  onClick={handleRequestBindCode}
                  disabled={bindCountdown > 0 || binding}
                  className="shrink-0 rounded-xl border border-pink-200 bg-pink-50 px-4 text-sm font-semibold text-[var(--coral-text)] transition hover:bg-pink-100 disabled:opacity-50"
                >
                  {bindCountdown > 0 ? `${bindCountdown}s` : "获取验证码"}
                </button>
              </div>
              {bindCaptchaVisible && (
                <div className="rounded-xl border border-pink-100 bg-pink-50/60 p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <p className="text-xs font-medium text-[var(--muted)]">人机验证：请输入图中的字符</p>
                    <button
                      type="button"
                      onClick={fetchBindCaptcha}
                      className="text-xs text-[var(--coral-text)] underline-offset-2 hover:underline"
                    >
                      换一张
                    </button>
                  </div>
                  <div className="flex items-center gap-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={bindCaptchaUrl} alt="人机验证码" width={140} height={48} className="rounded-lg border border-pink-200 bg-[var(--surface)]" />
                    <input
                      type="text"
                      value={bindCaptchaInput}
                      onChange={(e) => setBindCaptchaInput(e.target.value)}
                      placeholder="输入字符"
                      maxLength={6}
                      className="min-w-0 flex-1 rounded-xl border border-pink-200 bg-[var(--surface)] px-3 py-2 text-sm uppercase outline-none transition focus:border-pink-400"
                    />
                  </div>
                </div>
              )}
              {bindDevCode && (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-700">
                  开发模式：验证码为 <b>{bindDevCode}</b>
                </p>
              )}
              <button
                type="button"
                onClick={handleBindPhone}
                disabled={binding}
                className="w-full rounded-xl bg-[var(--coral)] py-2.5 text-sm font-semibold text-[var(--button-text)] transition hover:opacity-90 disabled:opacity-50"
              >
                {binding ? "绑定中…" : "确认绑定"}
              </button>
            </div>
          </section>
        )}

        {/* 登录方式管理（§5.2） */}
        <section className={cardCls}>
          <h2 className="mb-1 text-base font-semibold text-[var(--ink)]">登录方式</h2>
          <p className="mb-4 text-xs leading-relaxed text-[var(--muted)]">任一方式均可登录同一账号，至少保留一种</p>
          <ul className="space-y-2.5">
            {me.identities.map((id) => (
              <li key={id.provider} className="flex items-center justify-between rounded-xl border border-pink-100 bg-[var(--surface)] px-4 py-3">
                <div>
                  <p className="text-sm font-semibold text-[var(--ink)]">{PROVIDER_LABEL[id.provider] ?? id.provider}</p>
                  <p className="text-xs text-[var(--muted)]">{id.identifier}</p>
                </div>
                <button
                  type="button"
                  onClick={() => handleUnbind(id.provider)}
                  disabled={me.identities.length <= 1}
                  className="rounded-lg border border-pink-200 px-3 py-1.5 text-xs font-medium text-[var(--coral-text)] transition hover:bg-pink-50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  解绑
                </button>
              </li>
            ))}
          </ul>
        </section>

        {/* 改进计划偏好（§5.6，账号级，联动 localStorage） */}
        <section className={cardCls}>
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="mb-1 text-base font-semibold text-[var(--ink)]">用户改进计划</h2>
              <p className="text-xs leading-relaxed text-[var(--muted)]">
                开启时手部照片等数据可能被用于产品改进；关闭后停止该用途的数据收集。主动使用 AI 生图或云端识别时，仍会按功能提示发送必要内容。
                此偏好以账号为准，并同步到当前设备。
              </p>
            </div>
            <NeuToggle checked={improvementEnabled} onChange={(next) => void handleToggleImprovement(next)}>
              <span className="sr-only">用户改进计划</span>
            </NeuToggle>
          </div>
        </section>

        {/* 退出登录 */}
        <section className={cardCls}>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full rounded-xl border border-red-100 bg-red-50/70 py-3 text-sm font-semibold text-red-500 transition hover:bg-red-50"
          >
            退出登录
          </button>
        </section>
      </div>
    </AppShell>
  );
}
