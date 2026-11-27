# Relevo

Relevo es la CLI local de Lumbre Systems para respaldar archivos declarados de una app y restaurar una versión que se pueda ejecutar. Usa Node.js 20 en Linux, sin dependencias de npm. Usa `findmnt` y `flock` de `util-linux` para verificar el montaje y bloquear escrituras simultáneas.

## Probar desde GitHub

Requiere Linux, Node.js 20 o superior, y `findmnt` y `flock` de util-linux. Desde la raíz de una copia clonada:

```bash
node --test
node relevo.mjs --help
node ejemplo/app.mjs
```

El ejemplo contiene datos ficticios. Las pruebas escriben en directorios temporales bajo `/tmp` y `/dev/shm`. Las pruebas con un volumen simulado proporcionan datos de montaje de prueba y realizan copias y bloqueos reales sobre archivos temporales. La CLI consulta el montaje real.

## Uso

```bash
node relevo.mjs registrar <app> <carpeta> <archivo-relativo> [<archivo-relativo> ...]
node relevo.mjs respaldo <app>
node relevo.mjs estado <app>
node relevo.mjs versiones <app>
node relevo.mjs restaurar <app> <versión> <carpeta-nueva>
```

- `registrar` admite archivos regulares declarados individualmente, con rutas relativas como `config/ejemplo.json`. Rechaza rutas absolutas, componentes `..`, enlaces simbólicos y declaraciones repetidas. Un nombre registrado queda asociado a esa carpeta y esa lista.
- `respaldo` imprime el identificador de la versión si termina correctamente. Relevo valida el punto de montaje activo `/mnt/respaldo`, el UUID configurado en `RELEVO_UUID` y la escritura antes de crear archivos en el USB. Guarda versiones en `/mnt/respaldo/relevo/<app>/<versión>`. El bloqueo abarca el disco y la versión aparece cuando se renombra la copia terminada.
- `estado` muestra inicio y fin en UTC, resultado, versión y error del último intento. El registro vive en `${XDG_STATE_HOME:-$HOME/.local/state}/relevo` y se puede consultar sin el USB. Usá un directorio de estado en el disco local. Si el proceso se interrumpe abruptamente, el intento puede quedar como `iniciado` y una carpeta `.pendiente-*` puede quedar oculta del listado.
- `versiones` y `restaurar` funcionan con el USB montado en solo lectura. La restauración verifica SHA-256, recupera los permisos de los archivos y crea el destino en exclusiva. La carpeta padre debe existir en el disco local. Para restaurar en otro equipo alcanza con el USB y la CLI.

Hacé el respaldo con los archivos de la app estables. Esta versión copia archivos seleccionados y está pensada para código, configuración de ejemplo y datos ficticios. El cifrado y el manejo de secretos reales quedan para una etapa posterior.

## Configurar el volumen

Montá el volumen en `/mnt/respaldo` y verificá en tu equipo que sea el disco de respaldo esperado. Consultá el montaje y su UUID:

```bash
findmnt --mountpoint /mnt/respaldo --output TARGET,UUID,FSTYPE,OPTIONS
```

En esa sesión, asigná el UUID verificado a `RELEVO_UUID`. Mantené el identificador real en la configuración local.

```bash
export RELEVO_UUID='REEMPLAZAR-POR-UUID-VERIFICADO'
```

Los comandos `respaldo`, `versiones` y `restaurar` requieren el UUID. Relevo rechaza un montaje ausente o con un UUID diferente. El respaldo requiere escritura, mientras que listar versiones y restaurar admite el volumen montado en solo lectura. `registrar` y `estado` trabajan con archivos locales y no requieren el volumen.

Para un primer ensayo, registrá solo los archivos de `ejemplo/`. Si después respaldás ese ejemplo, usá un destino de restauración nuevo y ejecutá `node app.mjs` desde la copia recuperada. Las pruebas automatizadas cubren este ciclo con archivos temporales. La comprobación en un USB físico queda pendiente.
