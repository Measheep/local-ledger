@echo off
setlocal
set "LEDGER_DATA_DIR=%~dp0"
set "ledger_node=%~dp0runtime\node.exe"
if not exist "%ledger_node%" set "ledger_node=node"
"%ledger_node%" "%~dp0scripts\launch.js" %*
if errorlevel 1 pause
