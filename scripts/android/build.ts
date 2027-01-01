// 打安卓安装包：前端 → Rust 动态库 → Gradle。
// 不用 `cargo tauri android build`：它在 Windows 上要建符号链接，没开开发者模式就会失败。
// 用法：npm run build:android [-- --emulator] [--debuggable] [--dev] [--update-test] [--preview]
//   默认 arm64 真机包，未配置正式密钥时用测试签名；--emulator 换成 x86_64 模拟器。
//   --preview 换成单独的包名和名称，可以和正式版装在一起，用来手测。
//   --debuggable 出调试包：Rust 用调试编译，改一点只重编一点；可以用 adb run-as 和 chrome://inspect。
//   --dev 是调试包加电脑上的 Vite 页面：装好后经 adb reverse 加载，改前端立即生效。Ctrl+C 结束。
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { checkAndroidInputs, writeAndroidVersion } from "./inputs.ts";

const root = path.join(import.meta.dirname, "../.."), project = path.join(root, "src-tauri/gen/android"), windows = process.platform === "win32";
const known = ["--emulator", "--debuggable", "--dev", "--update-test", "--preview"], unknown = process.argv.slice(2).filter(argument => !known.includes(argument));
if (unknown.length) throw new Error(`不认识的参数：${unknown.join(" ")}`);
const [target, abi] = process.argv.includes("--emulator") ? ["x86_64-linux-android", "x86_64"] : ["aarch64-linux-android", "arm64-v8a"];
const dev = process.argv.includes("--dev"), debug = dev || process.argv.includes("--debuggable"), variant = debug ? "debug" : "release";
const updateTest = process.argv.includes("--update-test");
/** 和 app/build.gradle.kts 的 minSdk 一致。 */
const MIN_SDK = 28;

const ndk = process.env.NDK_HOME ?? process.env.ANDROID_NDK_HOME;
if (!ndk || !process.env.ANDROID_HOME || !process.env.JAVA_HOME) throw new Error("先设好 ANDROID_HOME、NDK_HOME 和 JAVA_HOME。");
const bin = path.join(ndk, "toolchains/llvm/prebuilt", fs.readdirSync(path.join(ndk, "toolchains/llvm/prebuilt"))[0], "bin");
const clang = path.join(bin, `${target}${MIN_SDK}-clang`), script = windows ? ".cmd" : "", executable = windows ? ".exe" : "", key = target.replaceAll("-", "_");
const generated = path.join(project, "app/src/main/java/com/bili/music/generated");
fs.mkdirSync(generated, { recursive: true });
writeAndroidVersion(project);
const env = {
  ...process.env,
  [`CC_${key}`]: clang + script, [`CXX_${key}`]: clang + "++" + script, [`AR_${key}`]: path.join(bin, "llvm-ar" + executable),
  [`CARGO_TARGET_${key.toUpperCase()}_LINKER`]: clang + script,
  // 安装包几乎全是这个动态库，正式包整体优化能小不少；调试包只留行号，编得快也装得快。电脑版的编译设置不变。
  ...(debug ? { CARGO_PROFILE_DEV_DEBUG: "line-tables-only" } : { CARGO_PROFILE_RELEASE_LTO: "true", CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "1" }),
  // Tauri 和 Wry 的构建脚本据此生成 Kotlin 源码和 Gradle 片段。
  WRY_ANDROID_PACKAGE: "com.bili.music", WRY_ANDROID_LIBRARY: "bili_music_lib", WRY_ANDROID_KOTLIN_FILES_OUT_DIR: generated, TAURI_ANDROID_PROJECT_PATH: project,
};
const run = (command: string, args: string[], cwd = root) => { console.log(`> ${path.basename(command)} ${args.join(" ")}`); execFileSync(command, args, { cwd, env, stdio: "inherit", shell: command.endsWith(".bat") }); };

if (!dev) run(process.execPath, ["node_modules/vite/bin/vite.js", "build"]);
// custom-protocol 决定页面从安装包里读还是从 devUrl 加载。
run("cargo", ["build", "--locked", ...(debug ? [] : ["--release"]), "-p", "bili-music", "--lib", "--target", target, ...(dev ? [] : ["--features", "tauri/custom-protocol"]), ...(updateTest ? ["--features", "update-test"] : [])]);
// 共用 Cargo 缓存时构建脚本可能没在当前目录生成文件，缺少保留规则也能打出无法启动的包。
checkAndroidInputs(project, generated);
// 只留这次的架构，免得上次的旧库混进安装包。
const libraries = path.join(project, "app/src/main/jniLibs");
fs.rmSync(libraries, { recursive: true, force: true });
fs.mkdirSync(path.join(libraries, abi), { recursive: true });
fs.copyFileSync(path.join(process.env.CARGO_TARGET_DIR ?? path.join(root, "target"), target, variant, "libbili_music_lib.so"), path.join(libraries, abi, "libbili_music_lib.so"));
run(path.join(project, windows ? "gradlew.bat" : "gradlew"), [variant === "debug" ? "assembleDebug" : "assembleRelease", `-PupdateTest=${updateTest}`, `-Ppreview=${process.argv.includes("--preview")}`], project);
const output = path.join(project, `build/app/outputs/apk/${variant}`);
const metadata = JSON.parse(fs.readFileSync(path.join(output, "output-metadata.json"), "utf8"));
const apk = path.join(output, metadata.elements[0].outputFile);
console.log(`${path.relative(root, apk)}  ${(fs.statSync(apk).size / 1024 / 1024).toFixed(1)} MB`);

if (dev) {
  const adb = path.join(process.env.ANDROID_HOME, "platform-tools", "adb" + executable);
  run(adb, ["install", "-r", apk]);
  run(adb, ["reverse", "tcp:1420", "tcp:1420"]);
  spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1"], { cwd: root, stdio: "inherit" });
  run(adb, ["shell", "am", "start", "-n", `${metadata.applicationId}/com.bili.music.MainActivity`]);
}
