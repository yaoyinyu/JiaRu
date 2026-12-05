import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // 此ESM审核器的局部WebAssembly.Module变量不属于Next.js模块运行时。
    files: ["model/runtime/audit-mask-f64-synthetic.mjs"],
    rules: { "@next/next/no-assign-module-variable": "off" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    // 构建产物备份目录（.next-hold-*/.next-failed-*/.next-prod-* 等）：与 .gitignore 的
    // `/.next-*/` 对齐。CI 是干净检出、不受影响，但本机这些目录会让 `npm run lint`
    // 报出数万条构建产物问题并以退出码 1 结束，失去本地门禁意义。
    ".next-*/**",
    ".next-deploy/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Project-specific ignores:
    "backup_ar_working/**",
    ".archive/**",
    "docs/**",
    "dev-log/**",
    // 本地冻结证据与一次性审核脚本单独验真，不作为业务lint输入。
    "model/reviews/**",
    "model/reports/**",
    "model/training/oneoff/**",
    "scripts/**",
    "public/vendor/**",
    "辅助材料/**",
    // 本地机器产物与变更前备份：均由 .gitignore 隔离、从不入库，但默认 `eslint`
    // 无参数运行时会扫描整个工作区。此前它们贡献了 2654 条问题中的绝大多数
    // （.backup-consumer-*/restored-app/.next 下的构建产物与 vendor bundle），
    // 既让 `npm run lint` 长期退出码 1、无法作为 CI 门禁，也把 src 下唯一一条
    // 真实警告淹没在噪音里。这里与 .gitignore 边界对齐。
    "output/**",
    ".backup-consumer-*/**",
    // 同上口径的其余 .gitignore 隔离目录（2026-12-05 实测）：
    // 根临时工作目录 `.tmp/` 累积 21356 个实验脚本与构建产物，单独贡献 197491 条问题，
    // 让全量 `npm run lint` 退出码 1；`model/reports/` 下个别目录权限异常时还会让
    // ESLint 直接 EPERM 崩溃（退出码 2）。两者都不入库，忽略后本机门禁恢复可用。
    ".tmp/**",
    ".tmp-test/**",
    "test-results/**",
    "playwright-report/**",
    ".playwright-cli/**",
    ".playwright-tmp/**",
    "coverage/**",
    "data/**",
    "certificates/**",
    "Ultralytics/**",
    "runs/**",
    "review-temp/**",
    "weights/**",
    "model/exports/**",
    "model/experiments/**",
    "model/debug/**",
    // 本机 Python 环境与依赖目录（含第三方库自带前端脚本），同由 .gitignore 隔离。
    ".venv*/**",
    ".deps-*/**",
    ".uv-python/**",
    ".uv-cache/**",
    ".py313/**",
  ]),
]);

export default eslintConfig;
