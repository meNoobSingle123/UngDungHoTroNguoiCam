@echo off
setlocal
cd /d "%~dp0"
set "JAVA_HOME=C:\Program Files\Android\Android Studio\jbr"
set "ANDROID_HOME=C:\Users\hoang\AppData\Local\Android\Sdk"
set "ANDROID_SDK_ROOT=%ANDROID_HOME%"
set "PATH=%JAVA_HOME%\bin;%ANDROID_HOME%\platform-tools;%ANDROID_HOME%\emulator;%PATH%"
"%ANDROID_HOME%\platform-tools\adb.exe" get-state >nul 2>&1
if errorlevel 1 (
  start "" "%ANDROID_HOME%\emulator\emulator.exe" -netdelay none -netspeed full -avd Pixel_8_Pro -camera-front webcam0
)
call npm.cmd run android
if errorlevel 1 pause
