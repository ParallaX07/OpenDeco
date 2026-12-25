@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0"
title Deco Panel
if not exist "node\node.exe" goto unzip
rem Settings meant for a Node you installed yourself must not change this one.
set "NODE_OPTIONS="
"node\node.exe" "dist\server\launch.mjs" %*
if not "%errorlevel%"=="0" pause
exit /b

:unzip
echo Unzip the whole folder first.
echo Right-click the zip, choose "Extract All", then open the extracted folder.
pause
exit /b 1
