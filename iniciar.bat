@echo off
cd /d "%~dp0"
if not exist node_modules (
  echo Instalando dependencias...
  call npm install --no-fund --no-audit
)
if not exist .env (
  echo Falta el archivo .env. Copie .env.example a .env y coloque la API key.
  pause
  exit /b 1
)
start "" http://localhost:3000
node server.js
pause
