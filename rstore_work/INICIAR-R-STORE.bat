@echo off
chcp 65001 >nul
cd /d "%~dp0"
title R Store

echo ========================================
echo              R STORE
echo ========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: No se encontro Node.js.
  echo Instala la version LTS desde https://nodejs.org/ y vuelve a abrir este archivo.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\express" (
  echo Instalando dependencias. Necesitas conexion a Internet...
  call npm install
  if errorlevel 1 (
    echo.
    echo ERROR: No se pudieron instalar las dependencias.
    echo Revisa tu conexion a Internet y vuelve a ejecutar este archivo.
    pause
    exit /b 1
  )
)

if not exist "images\fruits\.descargado" (
  echo Descargando imagenes de frutas a la carpeta local, solo la primera vez...
  call node descargar-imagenes.js
)

echo.
echo Iniciando R Store...
echo Cuando aparezca la direccion, abre http://localhost:3000
echo Para cerrar R Store, vuelve a esta ventana y pulsa Ctrl+C.
echo.
call npm start
if errorlevel 1 (
  echo.
  echo R Store se cerro por un error. Copia el mensaje de arriba para revisarlo.
  pause
)
