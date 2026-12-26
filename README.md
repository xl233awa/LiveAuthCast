# LiveAuthCast 鉴权直播系统 使用教程

LiveAuthCast 用于管理鉴权直播流，提供 RTMP 推流接入、推流/播放 Token 鉴权、HTTP-FLV 与 HLS 播放分发，以及本地可视化管理后台。

\---

## 目录结构

```text
LiveAuthCast/
├─ bin/
│  ├─ livecast.exe          主程序：管理后台、API、鉴权与播放代理由此提供
│  ├─ rtmp\\\\\\\_gateway.exe      推流与分发网关
│  ├─ libeay32.dll          加密库
│  └─ ssleay32.dll          加密库
├─ conf/
│  ├─ livecast.conf         推流、HLS、HTTP-FLV 与鉴权回调配置
│  └─ mime.types            文件类型配置
├─ data/
│  └─ streams.json          直播流与 Token 数据（首次启动自动生成）
├─ www/
│  ├─ index.html            管理后台页面
│  └─ hls/                  HLS 切片输出目录
├─ logs/                    运行日志
├─ tmp/                     临时目录
├─ ffmpeg/
│  └─ ffmpeg.exe            可选：本地试流工具
├─ start.bat                一键启动
├─ stop.bat                 一键停止
└─ README.md                本使用教程
```

\---

## 运行环境

* 操作系统：Windows 10 / Windows 11 / Windows Server（64 位）；
* 浏览器：Chrome、Edge、Firefox 等现代浏览器；
* 不需要安装 .NET、Python、Java 或数据库；
* 建议将程序放在纯英文路径下，例如 `D:\\\\\\\\LiveAuthCast`；
* 默认端口：`1935`、`8080`、`18080`、`8081` 不应被其他软件占用。

\---

## 快速开始

### &#x20;启动程序

1. 将整个 `LiveAuthCast` 文件夹复制到本机任意位置，例如 `D:\\\\\\\\LiveAuthCast`；
2. 双击 `start.bat`；
3. 程序启动后会自动打开浏览器并进入管理后台：
`http://127.0.0.1:8080/admin`
4. 如果没有自动打开浏览器，请手动访问上述地址。

启动成功后通常可以看到：

* 页面顶部显示“运行中 · RTMP 1935 · HTTP 8080”；
* 默认存在一条“演示直播”流，方便直接复制地址测试。

### &#x20;停止程序

双击 `stop.bat`，主程序和管理后台会全部退出，端口随之释放。

\---

