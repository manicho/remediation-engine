// src/domain/index.ts
var RUN_MODES = [
  "analyze",
  "propose",
  "verify-static",
  "verify-dynamic",
  "publish",
  "cleanup"
];
function isRunMode(value) {
  return RUN_MODES.includes(value);
}

// src/pipeline/index.ts
function runMode(mode) {
  return Promise.resolve({ mode, status: "noop" });
}

// src/main.ts
async function main(env = process.env) {
  const mode = (env["INPUT_MODE"] ?? "").trim();
  if (!isRunMode(mode)) {
    console.log(`::error::Invalid mode "${mode}". Expected one of: ${RUN_MODES.join(", ")}.`);
    return 1;
  }
  const outcome = await runMode(mode);
  console.log(`remediation-engine: mode "${outcome.mode}" finished (${outcome.status}).`);
  return 0;
}
if (!process.env["VITEST"]) {
  process.exitCode = await main();
}
export {
  main
};
