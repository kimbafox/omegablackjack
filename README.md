# Blackjack para OMEGANETICS

Este servicio tiene su propio dominio y sesión. Usa las cuentas existentes de
PostgreSQL y permite apostar OmegaCoin desde la billetera del usuario
autenticado. No crea cuentas ni billeteras. Las partidas se guardan en la base
de datos y se pueden continuar después de reiniciar o iniciar sesión de nuevo.

## Cómo jugar

1. Abre **Mi cuenta** e inicia sesión con una cuenta existente de OMEGANETICS.
   Consulta allí tu saldo y los últimos diez movimientos.
2. Elige una apuesta de al menos 5 OmegaCoin, en múltiplos de 5. Puedes escribir
   el monto o usar los botones para sumar o restar 5 o 10. No puedes apostar más
   que tu saldo disponible.
3. Pulsa **Revisar apuesta** y comprueba el importe y el saldo restante. Pulsa
   **Aceptar y apostar** para descontar la apuesta y repartir las cartas, o
   **Cancelar** para volver sin apostar.
4. Recibes dos cartas y ves una de las dos cartas de la banca. Si la partida
   no termina con el reparto inicial, elige **Pedir +** para recibir otra carta
   o **Plantarse** para terminar tu turno.
5. Al terminar la partida se muestra el resultado y se actualiza tu billetera.
   Debes terminar la partida en curso antes de hacer otra apuesta. Puedes
   continuar una partida guardada después de volver a iniciar sesión.

## Reglas del juego

El objetivo es acercarse a 21 sin pasarse y superar la puntuación de la banca.
Las cartas del 2 al 10 valen su número; J, Q y K valen 10. El as vale 11 o 1,
según lo que convenga para no pasarse de 21.

* **Red Joker:** se transforma al azar en 6, 7, 8, 9, 10, J, Q o K.
* **Black Joker:** se transforma al azar en A, 2, 3, 4 o 5. Si es un as, vale
  1 u 11 como cualquier otro as.
* Al aparecer un joker visible, su valor se revela tras una animación de
  8 segundos. El valor lo decide el servidor. El Black Joker muestra rayos y
  el Red Joker chispas doradas durante unos 5 segundos.
* Si tú o la banca suman 21 con las dos cartas iniciales, la partida termina:
  gana quien lo consiga; si ambos lo consiguen, empatan. Los jokers también
  cuentan según la carta en que se hayan transformado.
* Si ganas con un as y una J, Q o K en tus dos cartas iniciales, recibes el
  triple de la apuesta. Los jokers transformados en esas cartas también
  cuentan. Con as y 10 se aplica el premio normal; si la banca también tiene
  blackjack inicial, es empate y solo recuperas la apuesta.
* Si al pedir superas 21, pierdes. Si alcanzas 21, tu turno termina
  automáticamente y juega la banca.
* Cuando te plantas, la banca revela su carta oculta y pide hasta alcanzar al
  menos 17. Ganas si la banca se pasa de 21 o si tu puntuación es mayor;
  empatas si ambas puntuaciones son iguales y, de lo contrario, pierdes.

### Poderes de los ases

Si recibes un as real entre tus dos cartas iniciales, puedes aceptar o rechazar
su poder antes de continuar. No se activan los poderes si tú o la banca tienen
blackjack inicial. Los ases de la banca y los jokers transformados en as no
tienen poder.

* **Tréboles:** reemplaza tu segunda carta por otra aleatoria, incluso si esa
  carta es el propio as.
* **Corazones:** duplica tu apuesta descontando de tu saldo un importe igual al
  ya apostado. Necesitas saldo suficiente para aceptar.
* **Espadas:** reemplaza la primera carta de la banca por otra aleatoria.
* **Diamantes:** activa un premio adicional de 200 OmegaCoin, que solo se
  acredita si ganas y como máximo una vez por cuenta y día UTC. Si se alcanzó
  el saldo máximo permitido, el premio no se acredita. Al aparecer el as de
  diamantes se muestran manchas rojas durante unos 5 segundos.

Si recibes dos ases, decides sobre ellos en el orden en que aparecieron. Si una
sustitución elimina un as cuyo poder aún no se ha ofrecido, ese poder se pierde.
Si tras resolver los poderes tienes 21, la banca juega automáticamente.

## Apuestas y regalo diario

La apuesta se descuenta al confirmar. Una victoria normal paga el doble y el
blackjack especial de as con J, Q o K paga el triple; si empatas, recuperas la
apuesta y si pierdes no recibes devolución. Por ejemplo, con un saldo inicial
de 100 y una apuesta de 10, el saldo queda en 90 al apostar y termina en 110
con una victoria normal, 120 con el premio especial, 100 si empatas o 90 si
pierdes. No se permite apostar si el premio máximo excedería el saldo que puede
almacenar la billetera.

Al consultar la cuenta con sesión activa, se acreditan automáticamente 20
OmegaCoin una vez por cuenta y por día UTC. El saldo y los movimientos se
actualizan en la billetera existente.

El servidor controla las cartas, valida la sesión y guarda los movimientos.
Los cambios de saldo y la partida se registran en una única transacción; las
acciones repetidas con el mismo identificador no se aplican dos veces.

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
el juego crea automáticamente `blackjack_games`, `blackjack_actions`,
`blackjack_daily_rewards`, `blackjack_ace_rewards` y `blackjack_sessions`;
la cuenta debe tener permiso `CREATE` en el esquema correspondiente. Si no puede
crear las tablas y su índice, el servicio no arrancará.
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
  Cada sesión se registra en la base de datos. Cerrar sesión revoca esa sesión
  en el servidor y elimina la cookie, sin cerrar otras sesiones. Las
  solicitudes que ya se estén procesando pueden terminar. Al desplegar este
  cambio, las sesiones anteriores dejarán de funcionar y será necesario iniciar
  sesión de nuevo. Las sesiones caducadas de un usuario se eliminan al volver a
  iniciar sesión.
* El saldo, las apuestas y los regalos se gestionan por el ID de la sesión, sin
  aceptar un ID de usuario del navegador. Los importes se devuelven como
  cadenas para preservar los valores `BIGINT`.
* La billetera muestra los últimos diez movimientos en una lista desplazable.
* El límite de intentos está en la memoria de cada instancia y no reemplaza
  protección contra bots y límites de tráfico en el proxy o WAF de producción.
  No se debe exponer el puerto del servicio sin protección contra abuso.
* En producción se envía HSTS para que los navegadores utilicen HTTPS en el
  dominio del juego. Configura HTTPS correctamente antes del despliegue.

El resultado enviado por el navegador no se utiliza para acreditar monedas.
Ninguna medida garantiza seguridad absoluta: antes de usar saldos reales,
verifica la configuración de producción y realiza una revisión de seguridad.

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
