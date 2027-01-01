# LiveAuthCast 鉴权直播

Windows 本机管理 RTMP 推流、Token 鉴权、HTTP-FLV 和 HLS 分发。

## 启动与停止

1. 将项目放在可写目录，保留 `bin`、`conf`、`data`、`www`、`tools`、`logs` 和启动脚本。检查端口 1935、8080、8081、18080 未被占用。
2. 首次启动让服务生成本地配置和随机 Token。已有的 `data/streams.json` 请保留。双击 `start.bat`，浏览器打开 [直播看板](http://127.0.0.1:8080/admin)。默认有一条「演示直播」，也可以创建新流。服务以无窗口的独立后台进程运行，启动完成后可以关闭命令行窗口；这不是 Windows 系统服务，注销或关机仍会结束程序。
3. 复制推流地址，开始推流后点击「播放预览」。预览默认静音。复制按钮始终复制完整地址，页面默认遮住 Token。
4. 停止服务用当前项目目录中的 `stop.bat`。它按可执行文件的完整路径只停止本目录的实例，不会结束其他目录的同名服务。重复启动会复用已运行的本目录实例。更新网关配置后需要重启，重启会中断在线直播。

管理 API 可读取流地址及 Token。请在可信网络使用，并限制管理端和内部端口的访问。`data/streams.json`、日志、测试报告、设备指标和 HLS 缓存均已加入忽略规则，不要公开分发。分享配置格式时请用无凭据的 `data/streams.example.json`。旧版 Git 曾跟踪实际配置，升级前先在仓库外备份。曾经公开过的推流和播放 Token 都要重置，随后在 OBS 和客户端更新地址。

## 低延迟推流

### OBS

从看板复制 RTMP 推流地址。以 `rtmp://192.168.1.20:1935/live/demo?token=...` 为例，服务器填 `rtmp://192.168.1.20:1935/live`，串流密钥填 `demo?token=...`。请用看板上的实际 IP。

在本机打开看板时，四种推流和播放地址会自动用服务主机的 IPv4 显示和复制。优先选带默认网关的局域网网卡，网络变化后自动更新。没有可用地址或采集器时，回环地址显示为 `localhost`，仅限本机使用。使用已有域名或局域网地址访问看板时保留该主机名。预览使用原始同源地址，本机可继续使用 WebCodecs。

建议从以下参数开始，按画质和网络情况调整。

| 设置 | 建议 |
| --- | --- |
| 视频 | H.264，1920×1080，60 fps 或 1280×720，30 fps |
| 码率 | 1080p60 从 CBR 6000 kbps 起，720p30 从 3000 kbps 起，给音频和网络波动留出上行带宽 |
| 关键帧间隔 | 60 fps 推荐 30 帧，若只能填写整秒则用 1 秒。30 fps 用 1 秒 |
| 编码器 | x264 可用 `ultrafast` 和 `zerolatency`，硬编可选低延迟模式 |
| B 帧、前向预测和额外直播延迟 | 关闭，B 帧设为 0 |
| 音频 | AAC，48 kHz，128 kbps |

更快的编码预设在相同码率下会牺牲压缩效率。若上行拥塞，先降低码率或分辨率。服务器无法消除编码器自身的排队。

### 本机 FFmpeg

可选工具依赖 `ffmpeg/ffmpeg.exe`，需支持 libx264、AAC、RTMP、`-readrate_initial_burst` 和所用输入设备。以下命令在项目根目录的 PowerShell 中运行。请使用空闲且已启用的流，将 `demo` 替换为实际流 ID，按 Q 停止推流。

```powershell
# 15 秒测试图和静音音轨
.\tools\push.ps1 -StreamId demo -TestPattern -Seconds 15

# 1080p60，默认 6000 kbps。仅作用于测试图或明确指定的相机
.\tools\push.ps1 -StreamId demo -TestPattern -FullHD60 -Seconds 60
.\tools\push.ps1 -StreamId demo -Camera '摄像头名称' -FullHD60

# 视频文件，按原时间播放
.\tools\push.ps1 -StreamId demo -InputFile 'D:\video.mp4'

# 查看 DirectShow 设备名，再指定摄像头。麦克风可省略
.\ffmpeg\ffmpeg.exe -list_devices true -f dshow -i dummy
.\tools\push.ps1 -StreamId demo -Camera '摄像头名称' -Microphone '麦克风名称' -Fps 30 -BitrateKbps 3000
```

脚本从本机 API 获取当前推流地址。视频不做额外缩放，摄像头需支持指定帧率。60 fps 每 30 帧插入关键帧，其他帧率用 1 秒 GOP。禁用 B 帧和前瞻编码，限制码率突发和封装交织等待，及时刷新输出并启用 TCP_NODELAY。摄像头配麦克风时申请 25 ms 音频采集缓冲，实际延迟取决于驱动。测试图和延迟测试会预生成 100 ms 静音，避免合成音源阻塞视频。这两种测试无法反映实物采集设备引入的延迟。若 PowerShell 执行策略不允许运行脚本，请先检查本机策略和脚本内容。

### 预览和分发

- 建议在本机新版 Edge 或 Chrome 中打开 `http://127.0.0.1:8080/admin`，使用 H.264 视频和可选的 AAC 单声道或双声道音频。预览标记「HTTP-FLV · 低延迟」时，浏览器正在使用 WebCodecs 和 MediaStreamTrackGenerator 直接解码。画面按视频时间戳输出，预留 34～54 ms 吸收抖动。检测到持续高帧率后，缓冲下限可降至 24 ms。解码积压时暂停读入，避免大量关键帧缓存压垮解码器。每个轨道最多保留 12 帧或 250 ms。网络中断时等待 250 ms 重试直解一次，用户可取消。实际延迟还包括采集、编码、传输和显示耗时。
- 远端访问需安全上下文才能启用直接解码。本地回环地址可直接使用，其他地址建议使用 HTTPS 并保证流地址也支持 HTTPS。遇到缺少接口、解码失败或不支持的媒体格式时，自动尝试兼容播放器。兼容模式使用 mpegts.js，缓冲超过 350 ms 时尝试追至距末尾 120 ms 的位置。该模式显示的缓冲时间仅代表可播放数据长度。
- 网关 RTMP 分块为 128 KiB，用于减少高码率视频分片中观察到的丢帧。HLS 目标分片时长 1 秒，播放列表约 6 秒。实际分片取决于推流端的关键帧。网关会清理 `www/hls` 下过期的直播切片，请勿用该目录存放录像。
- 管理页使用 ES5 和 XMLHttpRequest，提供旧版布局和复制兼容处理。浏览器无法使用直接解码和 MSE 时尝试原生 HLS，也可复制地址给外部播放器。

## 设备占用率

`start.bat` 通过 Windows .NET Framework 自带的 C# 编译器构建后台控制助手，缺少时构建 `tools/DeviceMonitor.cs`，从 `tmp` 启动采集器。无需另装 .NET SDK。采集器跟随本目录的 livecast.exe 退出，每 2 秒更新 `www/metrics.json`，不另开端口。启动助手会先确认本目录的网关已就绪，再启动采集器；主服务启动失败会返回非零，不会把半启动实例报告为成功。可选采集器首次构建失败只提示指标不可用，不影响推流和管理。

顶部显示服务所在电脑的 CPU、内存和网络占用率。CPU 下方标注 Windows 报告的物理核心数。网卡按收发方向中较高的速率除以协商链路速率，取负载最高的一块，排除回环和隧道。该数值不能代表运营商提供的上行带宽。仅本机推流时，回环流量不计入网卡负载。

直接运行主程序、缺少编译器或目录不可写时，采集可能不可用，推流和管理功能仍可使用。看板不显示持续超过 8 秒未更新的样本。后台标签页暂停定时请求。

## 可选延迟测试

离线检查可运行 `node --test tools/playout.test.cjs`，覆盖 FLV 分包、30/60 fps 调度和积压后的恢复。

在测试副本中使用空闲流，测试会真实推流并增加计数。需要 Node.js 20+ 和上述 FFmpeg。前两项无需浏览器依赖。预览测试还需本机 Edge 和可由 Node 加载的 Playwright 包。

```powershell
node tools/measure-latency.cjs demo --reference
node tools/measure-latency.cjs demo --push --fhd --fps 60

# 1080p60 单路连续 10 分钟，前台窗口，允许浏览器使用 GPU
node tools/measure-latency.cjs demo --fhd --fps 60 --gpu --visible --long --strict --output tmp\soak.json

# 双路同时播放，测试中途模拟各自的 HTTP-FLV 断流，检测解码音画偏移
node tools/measure-latency.cjs demo --fhd --fps 60 --gpu --duration 60 --viewers 2 --reconnect --av --output tmp\multi.json

# 兼容播放路径
node tools/measure-latency.cjs demo --hd --compat --duration 60 --output tmp\compat.json

# 另开终端，等 60 fps 直播稳定后，检查 60 个 HLS 分片
node tools/check-hls.cjs demo 60 tmp\hls.json 60
```

- `--reference` 和 `--push` 各采 120 个视频包，测量从送入编码器到收到本机完整 FLV 包的时间。对比时请用相同分辨率、帧率和码率。
- 预览测试默认 640×360、30 fps、60 秒。`--hd` 为 720p，`--fhd` 为 1080p，帧率和码率由 `--fps` 和 `--bitrate`（kbps）设置。`--duration` 可覆盖 `--long` 的 600 秒。支持 1～8 个观看端，各端单独统计。`--gpu` 允许 Edge 选择硬件加速，不保证硬件解码。加 `--fullsize` 可将视频铺到与源分辨率相同的浏览器视口，并核实解码尺寸和元素尺寸。前台测试会尝试在标签页存续期间保持屏幕唤醒。
- 通过画面条码抽样校准媒体时间戳，再使用 `requestVideoFrameCallback` 的预计显示时间。回调晚到时取实际收到回调的时间作保守估算，这会高估部分样本。报告另存预计时间 `forecast` 和晚到统计 `callbackDelayMs`。默认排除开头 1500 ms 及主动重连到恢复首帧后 1500 ms，可用 `--warmup` 调节。完整样本和事件仍保留在 JSON。总帧号缺口、浏览器呈现计数增长和回调缺失要一起看。回调变慢可能源自后台限速。
- `--strict` 额外检查每端稳态采样帧率达到目标的 99%、帧间隔不超过 50 ms、P95 不超过 100 ms、没有中断事件和页面错误、直解未降级。任一不满足则返回非零退出码。普通模式仍会检查采样覆盖率、条码和时钟有效性。测试窗口内无异常也无法保证任意网络和设备永不卡顿。
- `--av` 每秒产生一次同步标记和短音，通过 Web Audio 静音分析。正偏移表示检测到解码音频的时刻较画面预计显示更晚。此指标受采样调度影响，不能代替扬声器与屏幕的实测。
- HLS 检查会依次验证分片序号、188 字节 TS 对齐和 FFmpeg 解码。最后一个参数用于检查固定帧率视频的时间戳连续性，变帧率时省略。需要提前建立输出目录。
- 真实端到端测试可双击打开 [实拍计时器](tools/optical-clock.html)。用推流摄像头拍摄时钟，另用高速摄像设备同时拍到原时钟和播放端，分散读取至少 30 帧的两组读数。这样可包含采集、网络、解码和实际显示耗时。合成测试不涵盖全部环节。
