# Blackjack para OMEGANETICS

Este servicio tiene su propio dominio y sesión. Usa las cuentas existentes de
PostgreSQL y permite apostar OmegaCoin desde la billetera del usuario
autenticado. No crea cuentas ni billeteras. Las partidas se guardan en la base
de datos y se pueden continuar después de reiniciar o iniciar sesión de nuevo.

## Reglas

* La apuesta mínima es 5 OmegaCoin, en múltiplos de 5. Los botones permiten
  sumar o restar 5 o 10; no se puede apostar más que el saldo disponible.
* La apuesta se revisa y confirma antes de repartir y descontar el saldo. Una victoria, incluido el blackjack
  inicial, paga el doble; un empate devuelve la apuesta y una derrota la pierde.
* Al visitar el juego con sesión activa se acreditan automáticamente 20
  OmegaCoin, una vez por cuenta y por día UTC.
* El servidor controla las cartas, valida la sesión y guarda los movimientos.
  Los cambios de saldo y la partida se registran en una única transacción; las
  acciones repetidas con el mismo identificador no se aplican dos veces.
  No se puede iniciar otra partida hasta terminar la partida en curso.

## Variables en Railway

Configura estas variables en el servicio del juego, sin subirlas al repositorio:

* `DATABASE_URL`: URL de PostgreSQL con acceso a las tablas existentes.
* `NODE_ENV`: `production`.
* `PUBLIC_ORIGIN`: origen HTTPS exacto del juego, por ejemplo
  `https://juego.example.com`, sin ruta ni barra final.
* `SESSION_SECRET`: secreto **nuevo e independiente** del sitio principal,
  aleatorio y persistente, de al menos 32 bytes. Para generar uno ejecuta
  `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`
  en tu equipo y guarda el resultado solo en Railway. No reutilices el secreto
  de OMEGANETICS.
* `GOOGLE_CLIENT_ID`: ID público de un cliente OAuth web de Google configurado
  para el juego. En Google Cloud añade `PUBLIC_ORIGIN` como origen autorizado
  de JavaScript y configura la pantalla de consentimiento y publicación. El
  cliente puede ser el usado por OMEGANETICS si también autoriza este origen.
* `PORT`: Railway lo proporciona automáticamente.

El servicio inicia con `npm start`; si falta alguna configuración requerida, no
arranca e indica qué variable falta, sin mostrar su valor. Para PostgreSQL usa
una conexión privada o TLS verificada según la configuración de Railway. Es
recomendable limitar los permisos de la cuenta de base de datos a las consultas
de usuarios, actualización de billeteras e inserción de movimientos necesarios.
Estas tablas y la columna `users.session_version` deben existir. Al arrancar,
el juego crea automáticamente `blackjack_games`, `blackjack_actions` y
`blackjack_daily_rewards`; la cuenta debe tener permiso `CREATE` en el esquema
correspondiente. Si no puede crear las tablas, el servicio no arrancará.
Los archivos copiados del backend de OMEGANETICS no se arrancan por separado;
el servidor del juego usa sus propias rutas de autenticación y billetera.

## Inicio de sesión y seguridad

* Correo y contraseña: se verifica `users.password_hash` con bcrypt. La
  contraseña se envía por HTTPS a este servidor y no se guarda.
* Google: el servidor verifica el token con Google y busca el `google_sub`
  existente. No crea cuentas ni vincula cuentas por correo. Una cuenta que
  todavía no tenga Google vinculado debe vincularse en OMEGANETICS primero.
* El juego emite su propia cookie `HttpOnly`, `Secure` y `SameSite=Strict`;
  no copia la sesión del otro sitio. La sesión dura 30 minutos y valida en cada
  consulta que la cuenta siga activa y su `session_version` no haya cambiado.
  Cerrar sesión elimina la cookie del navegador; un token robado previamente
  sigue válido como máximo hasta su vencimiento o el cambio de `session_version`.
* El saldo, las apuestas y los regalos se gestionan por el ID de la sesión, sin
  aceptar un ID de usuario del navegador. Los importes se devuelven como
  cadenas para preservar los valores `BIGINT`.
* La billetera muestra los últimos diez movimientos en una lista desplazable.
* El límite de intentos está en la memoria de cada instancia y no reemplaza
  protección contra bots y límites de tráfico en el proxy o WAF de producción.
  No se debe exponer el puerto del servicio sin protección contra abuso.

El resultado enviado por el navegador no se utiliza para acreditar monedas.

## Desarrollo y pruebas

Se requiere Node.js 20 o superior. Con las variables anteriores configuradas y
una base de desarrollo compatible:

```powershell
npm ci
npm start
npm test
```

En desarrollo `PUBLIC_ORIGIN` puede ser `http://localhost:3000`. Para probar las
transacciones con PostgreSQL, configura `TEST_DATABASE_URL` con una base local
aislada llamada `blackjack_test` y ejecuta `npm test`; la prueba crea y elimina
su propio esquema temporal. Las pruebas no verifican tus credenciales, la
configuración real de Google ni la base de Railway. No compartas variables,
contraseñas ni datos reales al pedir ayuda.
