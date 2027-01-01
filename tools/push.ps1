# Run only for an idle, enabled stream. Inputs are explicit to avoid unexpected capture.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$StreamId,
    [Parameter(Mandatory,ParameterSetName='Pattern')][switch]$TestPattern,
    [Parameter(Mandatory,ParameterSetName='File')][string]$InputFile,
    [Parameter(Mandatory,ParameterSetName='Camera')][string]$Camera,
    [Parameter(ParameterSetName='Camera')][string]$Microphone,
    [Parameter(ParameterSetName='Camera')]
    [Parameter(ParameterSetName='Pattern')][switch]$FullHD60,
    [ValidateRange(10,60)][int]$Fps = 30,
    [ValidateRange(256,50000)][int]$BitrateKbps = 3000,
    [ValidateRange(0,86400)][int]$Seconds = 0
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$ffmpeg = Join-Path $root 'ffmpeg\ffmpeg.exe'
if (!(Test-Path -LiteralPath $ffmpeg -PathType Leaf)) { throw 'Missing ffmpeg/ffmpeg.exe' }
$streams = (Invoke-RestMethod -Uri 'http://127.0.0.1:8080/api/streams' -TimeoutSec 5).streams
$stream = $streams | Where-Object { $_.id -ceq $StreamId }
if (!$stream.enabled -or $stream.rtmpPush -notlike 'rtmp://127.0.0.1:1935/*') {
    throw 'An enabled local stream is required.'
}

$size = '1280x720'
if ($FullHD60) {
    if ($PSBoundParameters.ContainsKey('Fps') -and $Fps -ne 60) {
        throw 'FullHD60 requires 60 fps.'
    }
    $size = '1920x1080'
    $Fps = 60
    if (!$PSBoundParameters.ContainsKey('BitrateKbps')) { $BitrateKbps = 6000 }
}
$maxInterleaveUs = if ($Fps -gt 50) { 10000 } else { 20000 }
$options = @('-hide_banner', '-loglevel', 'error', '-stats')
$audio = '0:a:0?'
switch ($PSCmdlet.ParameterSetName) {
    'Pattern' {
        $audio = '1:a:0'
        $options += @('-re', '-readrate_initial_burst', '0.01', '-f', 'lavfi', '-i', "testsrc2=size=${size}:rate=$Fps",
                      '-re', '-readrate_initial_burst', '0.1', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo')
    }
    'File' {
        $source = Get-Item -LiteralPath $InputFile
        if ($source.PSIsContainer) { throw 'Select a video file.' }
        $options += @('-re', '-readrate_initial_burst', '0.01', '-i', $source.FullName)
    }
    'Camera' {
        $source = "video=$Camera"
        if ($Microphone) { $source += ":audio=$Microphone" }
        $options += @('-f', 'dshow', '-framerate', $Fps)
        # The default DirectShow buffer can be smaller than a single raw 1080p frame.
        if ($FullHD60) { $options += @('-video_size', $size, '-rtbufsize', '32M') }
        if ($Microphone) { $options += @('-audio_buffer_size', '25') }
        $options += @('-i', $source)
    }
}
if ($Seconds) { $options += @('-t', $Seconds) }

# Cap high frame rate GOPs to bound the decoder burst on join.
$gop = if ($Fps -eq 60) { 30 } else { $Fps }
$bufferKbps = [int]($BitrateKbps / 2)
$options += @(
    '-map', '0:v:0', '-map', $audio, '-c:v', 'libx264', '-preset', 'ultrafast',
    '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-r', $Fps, '-g', $gop,
    '-sc_threshold', '0', '-bf', '0', '-b:v', "${BitrateKbps}k",
    '-maxrate', "${BitrateKbps}k", '-bufsize', "${bufferKbps}k",
    '-c:a', 'aac', '-ar', '48000', '-b:a', '128k',
    '-max_interleave_delta', $maxInterleaveUs, '-flush_packets', '1', '-tcp_nodelay', '1',
    '-flvflags', 'no_duration_filesize', '-f', 'flv', $stream.rtmpPush
)
& $ffmpeg @options
if ($LASTEXITCODE -ne 0) { throw "FFmpeg stopped with exit code $LASTEXITCODE." }
