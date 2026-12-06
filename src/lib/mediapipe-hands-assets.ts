export const MEDIAPIPE_HANDS_ASSET_BASE_PATH = "/vendor/mediapipe/hands";

export function resolveMediaPipeHandsAsset(fileName: string): string {
  const ownedPacketsEnabled = process.env.NEXT_PUBLIC_MEDIAPIPE_HANDS_OWNED_PACKETS === "1";
  const ownedRuntime = ownedPacketsEnabled && (
    fileName === "hands_solution_simd_wasm_bin.js" || fileName === "hands_solution_wasm_bin.js"
  );
  return `${MEDIAPIPE_HANDS_ASSET_BASE_PATH}${ownedRuntime ? "/owned-v1" : ""}/${fileName}`;
}
