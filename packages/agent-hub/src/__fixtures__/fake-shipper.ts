import { type ChildProcess, spawn } from "node:child_process";

// A live process whose command line names `ship-actions`, which is all the hook gate and `shipperAlive` check.
export function fakeShipper(): ChildProcess {
  return spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)", "ship-actions"], { stdio: "ignore" });
}
