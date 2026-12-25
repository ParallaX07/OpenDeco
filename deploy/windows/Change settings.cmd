@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0"
title Deco Panel settings
if not exist "node\node.exe" goto unzip
set "NODE_OPTIONS="
"node\node.exe" "dist\server\setup.mjs" %*
pause
exit /b

:unzip
echo Unzip the whole folder first.
echo Right-click the zip, choose "Extract All", then open the extracted folder.
pause
exit /b 1
