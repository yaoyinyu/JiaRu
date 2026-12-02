import Link from "next/link";
import { notFound } from "next/navigation";

import { FlowingShell, GlassPanel, PageHero } from "@/components/FlowingShell";

const demoUrl = "http://localhost:8080/?embedded=jiaru-main";

export default function ArDemoPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <FlowingShell maxWidth="max-w-7xl" className="gap-6">
      <PageHero
        eyebrow="临时模型 Demo"
        title="JiaRu Nail AR 独立模型试跑"
        description="这里先把 JiaRu_生图 里的独立 AR demo 临时嵌入主项目，用来验证摄像头、纹理列表和实时试戴效果。"
      />

      <GlassPanel className="overflow-hidden p-4 sm:p-5">
        <div className="mb-4 flex flex-col gap-3 rounded-3xl border border-[#ac5145]/15 bg-[var(--surface)] p-4 text-sm leading-6 text-gray-500 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-semibold text-[#292a27]">测试服务地址：{demoUrl}</p>
            <p>需要先保持 Python demo 服务运行在 8080 端口。点击 iframe 内的“启动摄像头”后，浏览器权限弹窗请选择允许。</p>
          </div>
          <Link
            href={demoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center justify-center rounded-full bg-[#ac5145] px-5 py-2.5 text-sm font-semibold text-white shadow-[var(--neu-out-sm)] transition hover:-translate-y-0.5"
          >
            新窗口打开
          </Link>
        </div>

        <div className="overflow-hidden rounded-[28px] border border-[var(--line)] bg-black shadow-[var(--neu-out-md)]">
          <iframe
            title="JiaRu Nail AR 模型 Demo"
            src={demoUrl}
            allow="camera; autoplay; fullscreen"
            // 2026-09-24 安全审计修复 L2：此前 iframe 完全无 sandbox，被嵌入的
            // 本地 demo 服务可自由顶层导航（把整页带到任意地址）。这里放开脚本与
            // 同源（摄像头 demo 需要执行脚本并保持自身源），但禁止顶层导航与插件。
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            className="h-[72vh] min-h-[620px] w-full border-0"
          />
        </div>
      </GlassPanel>
    </FlowingShell>
  );
}
