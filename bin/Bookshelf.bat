@echo off
setlocal EnableExtensions DisableDelayedExpansion
ver >nul
cd /d "%USERPROFILE%"
if errorlevel 1 goto failed
set "APP=%LOCALAPPDATA%\Bookshelf\app"
set "CLI=%APP%\node_modules\@trstyq\bookshelf\bin\bookshelf.mjs"
set "SHELF=%USERPROFILE%\Bookshelf"
set "URL=http://127.0.0.1:25647"

rem Keep npm and the application out of the user's data directory.
echo [1/3] Checking Node.js...
call :checkNode
if not errorlevel 1 goto ready
where.exe winget.exe >nul 2>&1
if errorlevel 1 goto needNode
echo Installing Node.js LTS with Windows Package Manager...
winget.exe install --id OpenJS.NodeJS.LTS --exact --source winget
if errorlevel 1 goto needNode
set "PATH=%ProgramFiles%\nodejs;%PATH%"
call :checkNode
if errorlevel 1 goto needNode

:ready
node.exe -e "require('net').createServer().once('error',()=>process.exit(1)).listen(25647,'127.0.0.1',function(){this.close()})"
if errorlevel 1 goto busy
if /i "%~1"=="update" goto install
if exist "%APP%\installed" if exist "%CLI%" goto launch

:install
echo [2/3] Installing Bookshelf 4.7.x from npm...
if exist "%APP%\installed" del "%APP%\installed"
call npm.cmd install --global --prefix "%APP%" --allow-scripts=better-sqlite3,sharp --no-audit --no-fund @trstyq/bookshelf@4.7
if errorlevel 1 goto failed
if not exist "%CLI%" goto failed
>"%APP%\installed" echo 4.7

:launch
if not exist "%SHELF%\" mkdir "%SHELF%"
cd /d "%SHELF%"
if errorlevel 1 goto failed
set "PAGE=/"
rem Never override a configured database or an explicit signup policy.
if defined REGISTRATION goto configured
if defined BOOKSHELF_DATA_DIR goto configured
if defined BOOKSHELF_DB_PATH goto configured
if exist ".env" goto configured
if exist ".env.local" goto configured
if exist ".env.production*" goto configured
if exist "data\active-migration.json" goto configured
if not exist "data\bookshelf.sqlite" goto signup
rem An interrupted first launch can leave a database without an administrator.
node.exe -e "const DB=require('module').createRequire(process.env.CLI)('better-sqlite3');const db=new DB('data/bookshelf.sqlite',{readonly:true});const user=db.prepare('SELECT 1 FROM member LIMIT 1').get();db.close();if(!user)process.exit(10)"
if "%errorlevel%"=="10" goto signup
if errorlevel 1 goto failed
goto configured

:signup
set "REGISTRATION=true"
set "PAGE=/signup"

:configured
echo [3/3] Starting Bookshelf in "%SHELF%"
echo Open %URL%%PAGE%  -  Press Ctrl+C to stop.
rem Wait for the web server instead of opening a browser before it is ready.
set "WAIT=const base=process.env.URL;let left=90;"
set "WAIT=%WAIT% function retry(){if(--left)setTimeout(check,500)}"
set "WAIT=%WAIT% function check(){const req=require('http').get(base+'/api/health',{agent:false},r=>{"
set "WAIT=%WAIT% r.resume();if(r.statusCode!==200)return retry();"
set "WAIT=%WAIT% require('child_process').spawn('explorer.exe',[base+process.env.PAGE],{stdio:'ignore'}).unref()});"
set "WAIT=%WAIT% req.setTimeout(1500,()=>req.destroy());req.on('error',retry)}check()"
start "" /b node.exe -e "%WAIT%"
node.exe "%CLI%" --hostname 127.0.0.1 --port 25647
if errorlevel 1 goto failed
exit /b 0

:checkNode
where.exe npm.cmd >nul 2>&1
if errorlevel 1 exit /b 1
node.exe -e "process.exit(Number(process.versions.node.split('.')[0])>=22?0:1)" >nul 2>&1
exit /b %errorlevel%

:needNode
echo Install Node.js LTS from https://nodejs.org/ and reopen Bookshelf.bat.
goto failed

:busy
echo Port 25647 is in use. If Bookshelf is running, open %URL% in your browser.
echo Stop the running server before installing or updating.
pause
exit /b 1

:failed
echo Bookshelf could not start. Check the messages above.
pause
exit /b 1
