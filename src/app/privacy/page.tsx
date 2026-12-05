import { AppShell } from "@/components/AppShell";
import { ImprovementProgramToggle } from "@/components/ImprovementProgramToggle";

const principleSections = [
  { number: "01", icon: "shield", title: "本地优先", text: "「甲如」默认在浏览器本地完成照片、摄像头画面与识别计算的处理，让你的个人内容留在自己的设备上。" },
  { number: "02", icon: "cloud-off", title: "数据由你掌控", text: "我们提供「用户改进计划」开关（默认开启，见下方）：开启期间，手部照片等数据可能被用于改进产品效果；你可以随时关闭，关闭后不再上传改进计划数据。你在 AI 生图等功能的主动操作仍会按下方说明发送对应内容。" },
  { number: "03", icon: "eye-off", title: "不追踪", text: "我们不使用 Cookie 追踪你的使用行为，没有广告追踪。账号体系完全可选：不登录也能使用全部核心功能，登录信息仅用于账号管理（见「账号与登录」），不会被用于广告或出售。" },
];

const featureSections = [
  { number: "04", icon: "brush", title: "图片试色", badge: "数据：默认本地", text: "在试色编辑器中，上传的照片默认只在浏览器本地完成校验、解码与 Canvas 涂色；满意的结果由你主动点击「保存」下载到设备。若你开启「用户改进计划」，手部照片可能被上传用于改进产品。" },
  { number: "05", icon: "sparkles", title: "AI 生图", badge: "数据：文字与可选参考图 → 第三方", text: "选择参考图时，图片先在浏览器本地预览和压缩。点击「生成」后，服务端才会将描述文字及所选参考图发送给当前引擎（Agnes AI 或火山方舟 Seedream），用于完成本次请求；未选择参考图时仅发送文字。服务商的保留和使用规则以其实际服务条款为准。关闭产品改进计划后，这项主动生成服务仍按上述方式工作。生成结果由浏览器访问第三方图片地址，请避免在描述中填写手机号、身份证号等敏感信息。生成受身份、每日次数和全局预算约束。" },
  { number: "06", icon: "camera", title: "AR 实时预览", badge: "数据：默认仅内存", text: "AR 模式中摄像头画面默认仅在浏览器内存中实时处理（手部关键点检测与指甲绘制），不录制、不存储。若你开启「用户改进计划」，手部画面可能被上传用于改进产品。AR 预览不提供保存功能，关闭页面后画面即消失。" },
  { number: "07", icon: "search", title: "自动识别与图库", badge: "数据：默认本地；云端模式可选", text: "自动识别默认在浏览器本地完成。切换到「云端」并确认提示后，当前图片及尺寸会发送到配置的火山方舟视觉服务或自托管云端抠图服务；界面会说明用途，服务商的数据处理以实际条款为准。「精细抠图（本机）」仅在配置后按主动操作发送到本机服务。图库包含内置素材和你收录的图片；收录图片、提示词和作品保存在当前浏览器，单条删除提供5秒撤销，清空需确认。关闭页面会保留收录；共享设备请在离开前清理本地作品。" },
  { number: "08", icon: "user", title: "账号与登录", badge: "数据：服务端数据库", text: "账号完全可选。手机验证码登录会向服务端提交你的手机号；微信登录会获取你的微信昵称与头像。两者仅用于创建账号、维持登录状态与账号管理，存储于服务端数据库，不用于广告或出售。不登录时，核心功能照常可用。" },
  { number: "09", icon: "sparkles", title: "个性化分析推荐", badge: "数据：默认本地", text: "「个性化分析」在你的浏览器本地完成甲面识别、肤色采样与规则计算，分析结果（含图片、采样像素、肤色、手型与甲面观察）默认不上传；即使你开启「用户改进计划」，本功能的分析结果也不进入上传通道。推荐属于可解释的启发式建议，不构成医疗或诊断结论。" },
];

const otherSections = [
  { number: "10", icon: "link", title: "第三方服务", text: "主动 AI 生图使用 Agnes AI 或火山方舟 Seedream；可选云端识别使用已配置的视觉或自托管抠图服务。各入口只提交当前请求所需文字、所选图片和尺寸信息，接收方及触发动作见功能提示。服务商的数据保留和使用以其实际条款为准。本机抠图由自托管服务处理。产品改进计划的偏好与这些主动网络功能分别管理。" },
  { number: "11", icon: "shield-check", title: "你的权利", text: "你可以随时关闭下方的「用户改进计划」开关——关闭后不再上传改进计划数据；你在 AI 生图等功能的主动操作仍会按上述说明发送对应内容。已上传的数据如需删除，欢迎随时联系我们。" },
  { number: "12", icon: "file-text", title: "政策更新", text: "本页会随功能变化及时更新，更新日期见页面底部。涉及数据流向的重大变化会在本页显著说明。" },
];

function Icon({ name }: { name: string }) {
  const props = {
    viewBox: "0 0 24 24",
    width: 20,
    height: 20,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (name) {
    case "shield":
      return <svg {...props}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>;
    case "cloud-off":
      return (
        <svg {...props}>
          <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
          <path d="m2 2 20 20" />
        </svg>
      );
    case "eye-off":
      return (
        <svg {...props}>
          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
          <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
          <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
          <path d="m1 1 22 22" />
        </svg>
      );
    case "brush":
      return (
        <svg {...props}>
          <path d="m9.06 11.9 8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08" />
          <path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02z" />
        </svg>
      );
    case "sparkles":
      return (
        <svg {...props}>
          <path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" />
          <path d="M20 3v4" />
          <path d="M22 5h-4" />
          <path d="M4 17v2" />
          <path d="M5 18H3" />
        </svg>
      );
    case "camera":
      return (
        <svg {...props}>
          <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
          <circle cx="12" cy="13" r="4" />
        </svg>
      );
    case "search":
      return (
        <svg {...props}>
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.35-4.35" />
        </svg>
      );
    case "link":
      return (
        <svg {...props}>
          <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
          <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
        </svg>
      );
    case "shield-check":
      return (
        <svg {...props}>
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          <path d="m9 12 2 2 4-4" />
        </svg>
      );
    case "user":
      return (
        <svg {...props}>
          <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
          <circle cx="12" cy="7" r="4" />
        </svg>
      );
    case "file-text":
      return (
        <svg {...props}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6" />
          <path d="M16 13H8" />
          <path d="M16 17H8" />
          <path d="M10 9H8" />
        </svg>
      );
    default:
      return null;
  }
}

function SectionCard({ number, icon, title, text, badge }: { number: string; icon: string; title: string; text: string; badge?: string }) {
  // 隐私说明属于静态内容（方案 §8.2 Level 1）：细边框、无浮起阴影、hover 不位移。
  return (
    <section className="group relative overflow-hidden rounded-[26px] border border-[var(--line)] bg-[var(--surface)] p-6">
      <span aria-hidden className="pointer-events-none absolute right-0 -top-3 select-none text-[120px] font-black leading-none text-[var(--coral-soft)] transition-colors duration-300 group-hover:text-[var(--line)]">
        {number}
      </span>
      <div className="relative">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--coral-soft)] text-[var(--coral-text)] shadow-[var(--icon-inset-shadow)]">
          <Icon name={icon} />
        </span>
      </div>
      <h2 className="relative mt-5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-lg font-semibold text-[var(--ink)]">
        {title}
        {badge ? (
          <span className="rounded-full border border-pink-200/60 bg-pink-50/80 px-2.5 py-0.5 text-[12px] font-semibold tracking-wide text-[var(--coral-text)]">{badge}</span>
        ) : null}
      </h2>
      <p className="relative mt-3 text-sm leading-7 text-[var(--muted)]">{text}</p>
    </section>
  );
}

function GroupHeader({ text }: { text: string }) {
  return (
    <div className="mb-6 mt-10 flex items-center gap-3">
      <span className="h-px flex-1 bg-[var(--line)]" />
      <span className="text-base font-bold tracking-[.12em] text-[var(--ink)]">{text}</span>
      <span className="h-px flex-1 bg-[var(--line)]" />
    </div>
  );
}

export default function PrivacyPage() {
  return (
    <AppShell eyebrow="Privacy by Design" title="你的照片，始终属于你" description="透明说明每一项数据如何流动。默认本地处理，改进计划默认开启、可随时关闭。">
      <GroupHeader text="核心原则" />
      <div className="grid gap-4 md:grid-cols-3">
        {principleSections.map((section) => (
          <SectionCard key={section.number} {...section} />
        ))}
      </div>
      <GroupHeader text="用户改进计划" />
      <ImprovementProgramToggle />
      <GroupHeader text="各功能的数据流向" />
      <div className="grid gap-4 md:grid-cols-2">
        {featureSections.map((section) => (
          <SectionCard key={section.number} {...section} />
        ))}
      </div>
      <GroupHeader text="第三方、权利与更新" />
      <div className="grid gap-4 md:grid-cols-3">
        {otherSections.map((section) => (
          <SectionCard key={section.number} {...section} />
        ))}
      </div>
      <div className="mt-10 flex flex-col items-center justify-between gap-3 rounded-[26px] border border-pink-100/70 bg-[var(--surface)] px-6 py-6 text-center sm:flex-row sm:text-left">
        <div>
          <p className="text-sm font-medium text-[var(--ink)]">仍有关于隐私的问题？</p>
          <p className="mt-1 text-xs text-[var(--muted)]">我们乐意说明每一个处理环节。</p>
        </div>
        <a href="mailto:3181484805@qq.com" className="inline-flex min-h-11 items-center rounded-full bg-[var(--ink)] px-6 py-3 text-xs font-medium text-[var(--button-text)] shadow-[var(--neu-out-sm)] transition hover:bg-[var(--coral-deep)] hover:shadow-[var(--neu-out-hover)]">联系我们</a>
      </div>
      <p className="mt-8 text-center text-xs tracking-wide text-[var(--muted)]">最后更新：2026 年 12 月 2 日</p>
    </AppShell>
  );
}
