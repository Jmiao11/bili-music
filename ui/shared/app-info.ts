interface ThirdPartyNotice {
  readonly name: string;
  readonly license: string;
  readonly usage: string;
}

const APP_NAME = "Bili Music";
const APP_VERSION = typeof __APP_VERSION__ === "string" && __APP_VERSION__ ? __APP_VERSION__ : "2.1.0";
const APP_TAGLINE = "音乐，不止于屏幕";

const APP_LICENSE = {
  name: "MIT License",
  copyright: "Copyright (c) 2026 Jmiao11",
  summary: "本项目基于 MIT 协议开源，允许在保留版权与许可声明的前提下自由使用、修改与分发。",
  text: [
    "MIT License",
    "",
    "Copyright (c) 2026 Jmiao11",
    "",
    "Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the \"Software\"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:",
    "",
    "The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.",
    "",
    "THE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.",
    "",
    "Viewer.js",
    `The MIT License (MIT)

Copyright 2015-present Chen Fengyuan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.`,
    "",
    "Lucide",
    `ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

Some Lucide icons are derived from the Feather project:

The MIT License (MIT) (for the icons derived from Feather)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
    "",
    "BiliMusic-Desktop（视频画面跟随声音、弹幕分行的部分）",
    "MIT License，全文同上。Copyright (c) 2026 BiliMusic Contributors",
    "",
    "OpenCC 繁简词典（Apache-2.0）",
    typeof __OPENCC_LICENSE__ === "string" ? __OPENCC_LICENSE__ : "",
  ].join("\n"),
} as const;

const THIRD_PARTY_NOTICES: readonly ThirdPartyNotice[] = [
  { name: "Vue 3", license: "MIT", usage: "前端响应式视图与组件渲染" },
  { name: "Reka UI", license: "MIT", usage: "无障碍下拉选择与交互原语" },
  { name: "Lucide / Feather", license: "ISC / MIT", usage: "界面图标，部分图形有改动" },
  { name: "Tauri v2", license: "Apache-2.0 / MIT", usage: "跨平台桌面容器与系统桥接" },
  { name: "Axum / Tokio / Reqwest", license: "MIT / Apache-2.0", usage: "本地音频代理、异步运行时与网络请求" },
  { name: "Symphonia / ebur128", license: "MPL-2.0 / MIT", usage: "音频解码与 EBU R128 响度分析" },
  { name: "Serde / image / zip / keyring / rfd", license: "MIT / Apache-2.0", usage: "序列化、背景图处理、备份归档、凭据存储与文件对话框" },
];

export { APP_LICENSE, APP_NAME, APP_TAGLINE, APP_VERSION, THIRD_PARTY_NOTICES };
