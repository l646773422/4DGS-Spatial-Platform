# Project-local, portable Windows x64 install. Run from any directory.
$ErrorActionPreference='Stop'
$toolRoot=Join-Path (Resolve-Path "$PSScriptRoot\..\..").Path 'dist\stage-tools'
New-Item -ItemType Directory -Path $toolRoot -Force | Out-Null
function Install-StageArchive([string]$Name,[string]$Url,[string]$Digest,[string]$Exe) {
    $archive=Join-Path $toolRoot "$Name.zip"
    if (!(Test-Path -LiteralPath $archive)) {
        curl.exe -fsSL --retry 3 -o $archive $Url
        if ($LASTEXITCODE) { throw "Could not fetch $Name" }
    }
    if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $Digest) {
        throw "SHA-256 mismatch for $archive"
    }
    $binary=Join-Path $toolRoot $Exe
    if (!(Test-Path -LiteralPath $binary)) {
        tar.exe -xf $archive -C $toolRoot
        if ($LASTEXITCODE) { throw "Could not extract $Name" }
    }
    return $binary
}
$blender=Install-StageArchive blender 'https://download.blender.org/release/Blender4.5/blender-4.5.3-windows-x64.zip' '6b657c8bdd3a7b65b07b9e1ae17eb4be7dd4aa23121da7f3d3354fc2551330a7' 'blender-4.5.3-windows-x64\blender.exe'
$ffmpeg=Install-StageArchive ffmpeg 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip' 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd' 'ffmpeg-9.1-essentials_build\bin\ffmpeg.exe'
Copy-Item -LiteralPath "$PSScriptRoot\package.json","$PSScriptRoot\package-lock.json" -Destination $toolRoot
Push-Location $toolRoot
try {
    if (!(Test-Path '.\node_modules\@gpu-tex-enc\basis\bin\win32-x64\basisu.exe') -or
        !(Test-Path '.\node_modules\.bin\gltf-transform.cmd') -or
        (Get-Content '.\node_modules\@gltf-transform\cli\package.json' -Raw | ConvertFrom-Json).version -ne '4.5.1') {
        npm.cmd ci --no-audit --no-fund
        if ($LASTEXITCODE) { throw 'glTF-Transform installation failed' }
    }
    & .\node_modules\.bin\gltf-transform.cmd --version
    if ($LASTEXITCODE) { throw 'glTF-Transform smoke test failed' }
    & $blender -b --factory-startup --python-exit-code 1 --python-expr "import bpy; bpy.context.scene.render.engine='CYCLES'; bpy.context.scene.cycles.device='CPU'; print(bpy.app.version_string, bpy.context.scene.cycles.device)"
    if ($LASTEXITCODE) { throw 'Blender smoke test failed' }
    & $ffmpeg -hide_banner -version
    if ($LASTEXITCODE) { throw 'FFmpeg smoke test failed' }
} finally { Pop-Location }

