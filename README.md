# NCTD Manifest Parser

WebApp en Node.js y Express que convierte el manifiesto de viajes de North County Transit District ("Viajes") en el CSV de importación de TOBI ("Output"). Aplica las reglas de `config/rules/nctd_manifest_parser_rules_v2.18.0.json`. Es una cadena de capas: v2.18.0 → v2.17.0 → v2.16.0 → v2.15.0 → v2.14.0 → v2.13.0 → v2.12.0 → v2.11.0 → v2.10.0 → v2.9.0 → v2.8.3 → v2.8.2 → v2.8.1 → v2.8.0 → v2.7.1 → v2.7.0 → v2.6.0 → v2.5.0. La App carga la v2.5.0 y le aplica en orden los cambios de cada capa. Por eso las dieciocho versiones deben estar en `config/rules/`.

## Requisitos

- Node.js 22 o superior
- npm

## Instalación y arranque

```bash
npm install
npm start
```

La App escucha en **http://localhost:3600**. Para otro puerto: `PORT=4000 npm start`.

Modo desarrollo, que reinicia el servidor al guardar cambios:

```bash
npm run dev
```

Con el catálogo en la base de datos de pruebas (lee `.env`, ver abajo):

```bash
npm run dev:db
```

Pruebas (casos AT del JSON, matriz TC-001 a TC-028 de la v2.0 y pruebas de campos e ingesta):

```bash
npm test
```

## Catálogo en base de datos (DynamoDB, regla CATALOG-STORAGE-001, v2.8.3)

Sin variables de entorno la App funciona como siempre: el catálogo es el CSV que se sube cada día. Con estas variables el catálogo vive en una tabla de DynamoDB y la App lo lee sola:

| Variable | Valor |
| --- | --- |
| `CATALOG_STORE` | `dynamodb` (`memory` para probar sin AWS; no guarda nada al reiniciar) |
| `CATALOG_TABLE` | `nctd-passengers-prod` en Render, `nctd-passengers-stage` para pruebas |
| `AWS_REGION` | `us-east-2` (Ohio, donde están las tablas) |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Llave del usuario de IAM de esa tabla |
| `CATALOG_ACCESS_KEY` | Clave que se escribe en la App para leer o cambiar el catálogo. Cambiarla desconecta todos los equipos recordados |

Sin `CATALOG_ACCESS_KEY` la App no arranca en modo base de datos, porque la URL es pública. Para trabajar en tu computadora copia `.env.example` a `.env` (no se sube a git) y usa `npm run dev:db`.

Cómo funciona:

- Al procesar, la App lee toda la tabla y la aplica igual que un catálogo subido (CATALOG-001, con sus migraciones).
- **Equipo recordado (v2.9.0, CATALOG-REMEMBER-DEVICE-001):** la clave se escribe una sola vez por computadora. El servidor deja una cookie firmada (HttpOnly, SameSite=Strict, Secure en HTTPS) que dura 60 días, y la App se conecta sola al abrirla. "Olvidar este equipo" la borra. La cookie no contiene la clave. Después de 5 claves incorrectas desde el mismo equipo hay que esperar 15 minutos.
- Procesar no escribe nada. Después de revisar el resultado, el botón **Guardar resultado** escribe los pasajeros nuevos y, si se usó la numeración consecutiva, el último Leg ID V2. Hazlo antes de llevar el Output a TOBI.
- **Contador de Leg ID V2 (v2.9.0, LEG-ID-V2-COUNTER-001):** el último número consecutivo guardado vive en la misma tabla (registro `#LEG_ID_V2_SEQ`, que nunca aparece como pasajero). "Iniciar en" se llena solo con el número siguiente. Si un rango se encima con números ya guardados, no se registra y la App pide reprocesar desde el número libre, para que TOBI nunca reciba un L repetido. Cada tabla lleva su propio contador.
- Cada pasajero se escribe con una condición (`attribute_not_exists`): si el MRN ya existe, nunca se sobrescribe. Si otro proceso guardó el mismo pasajero mientras revisabas, la App lo avisa y pide volver a procesar.
- **Importar un CSV:** carga un `NCTD_Passengers_<AAAAMMDD>_UPDTD.csv` a la tabla (se usa para la carga inicial). Aplica las migraciones; los MRN que ya están se conservan.
- **Descargar respaldo:** exporta toda la tabla como CSV. La página ya no muestra la descarga "Pasajeros actualizado" de cada proceso (4 de diciembre); la API la conserva.

Tabla: llave de partición `mrn` (String, MRN solo con letras y números en mayúsculas, `82475PCA`); atributos `firstName`, `lastName`, `mrnNumber`, `telephone`, `addedAt`, `ord` y `source`. Capacidad aprovisionada, clase DynamoDB Standard: prod 10/10 y stage 5/5, dentro del nivel siempre gratuito de AWS (25 GB, 25 RCU y 25 WCU por región).

Permisos del usuario de IAM (uno por tabla; cambia `<CUENTA>` y el nombre de la tabla):

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": ["dynamodb:DescribeTable", "dynamodb:Scan", "dynamodb:PutItem", "dynamodb:UpdateItem"],
    "Resource": "arn:aws:dynamodb:us-east-2:<CUENTA>:table/nctd-passengers-prod"
  }]
}
```

### Migrar la tabla al prefijo NCTD (v2.11.0, una sola vez por tabla)

Mientras la tabla no esté migrada, la App reconoce a los pasajeros guardados sin prefijo como si lo tuvieran, no escribe sus llaves y muestra el aviso `CATALOG_MRN_PREFIX_PENDING`. La migración mueve cada pasajero a la llave con prefijo (`1365` → `NCTD1365`) y agrega el prefijo a `mrnNumber`. Los nombres, el teléfono, `addedAt`, `ord`, `source` y el contador `#LEG_ID_V2_SEQ` no cambian.

1. En IAM agrega `"dynamodb:DeleteItem"` a la política de la tabla (DynamoDB no permite cambiar una llave: se escribe la nueva y se borra la vieja).
2. Ensayo, que no escribe nada: `node --env-file=.env scripts/migrate-mrn-prefix.js --table nctd-passengers-stage`
3. Migración: agrega `--apply`. Antes de escribir guarda un respaldo JSON de la tabla en `backups/` (no se sube a git). Cada pasajero se mueve en una transacción: la llave nueva solo se crea si no existe y la vieja solo se borra si no cambió.
4. Si el script se corre otra vez, no cambia nada. Si encuentra una llave con prefijo que ya existe con otros datos, deja las dos y las reporta.
5. Quita `"dynamodb:DeleteItem"` de la política.

`--table` tiene que ser igual a `CATALOG_TABLE` del archivo `.env` que usas, para no tocar PROD por error. Para PROD usa un archivo aparte con las llaves del usuario de PROD, por ejemplo `.env.prod` (los archivos `.env.*` no se suben a git), y `--table nctd-passengers-prod`.

### Corregir nombres del catálogo (v2.17.0, una sola vez por tabla)

Los pasajeros guardados mientras se quitaban los apodos quedaron sin ellos en el catálogo, y el catálogo manda sobre el nombre del Output. `scripts/fix-catalog-names.js` pone los nombres de `catalog_name_corrections` (CATALOG-NAME-FIX-001): `NCTD3168` → `DURFEY` / `ANDREW (DREW)` (así está en TOBI) y `NCTD85175` → `MATTHEWS` / `SCOTT (MICHAEL)`. Solo cambia `firstName` y `lastName`; basta con los permisos de siempre (Scan y UpdateItem).

1. Ensayo, que no escribe nada: `node --env-file=.env.stage scripts/fix-catalog-names.js --table nctd-passengers-stage`
2. Corrección: agrega `--apply`. Antes de escribir guarda un respaldo JSON de la tabla en `backups/`. Cada nombre solo cambia si el pasajero sigue como se leyó.
3. Para PROD: `node --env-file=.env.prod scripts/fix-catalog-names.js --table nctd-passengers-prod`, y luego con `--apply`.
4. Si un pasajero no está en la tabla, no se escribe nada: entra con el nombre nuevo la primera vez que se guarde. Si el script se corre otra vez, no cambia nada.

## Uso

1. **Sección 1:** carga Viajes (`.xlsx` o `.csv`) y el catálogo de Pasajeros (`.csv`, el `NCTD_Passengers_<AAAAMMDD>_UPDTD.csv` del día anterior). Cada archivo se muestra en su datagrid. Arriba del datagrid de Pasajeros hay una barra de búsqueda que filtra mientras escribes por nombre, MRN o teléfono (sin importar mayúsculas ni acentos; en el teléfono se ignoran espacios y guiones) y dice cuántos pasajeros coinciden.
2. Opcional: marca "Cambiar la fecha de los viajes", elige la nueva fecha y pulsa "Cambiar la fecha". Cambian Trip Date, Pickup Time, Dropoff Time, Pickup Date Only, Dropoff Date Only, Vendor ID y Leg ID (regla `trip_date_override`).
3. Pulsa "Procesar la información".
4. **Sección 2:** revisa el resumen y Output, busca por First Name, Last Name o Tobi MRN y descarga:
   - "Descargar archivo CSV para TOBI": `<Viajes>_TOBI.csv`, en verde (solo si no hay colisiones de ID ni emparejamientos ambiguos; si los hay, la exportación se bloquea)
   - "Descargar Invalid Trips": `<Viajes>_INVALID_TRIPS.csv`, en rojo (solo si hay filas inválidas o con excepción)

   En el resumen, la tarjeta de filas válidas se muestra en verde y la de filas inválidas en rojo, con los mismos colores del aviso "Listo para importar en TOBI" y de la exportación bloqueada. Desde el 4 de diciembre la página ya no ofrece "Descargar Pasajeros actualizado": el catálogo vive en DynamoDB y su copia se baja con "Descargar respaldo". La API conserva `GET /api/jobs/:jobId/pasajeros`.

## Estructura

```text
server.js                      Servidor Express (puerto 3600)
config/rules/                  Reglas en JSON (fuente única de reglas)
src/parser/ingestion.js        Lectura de XLSX y CSV
src/parser/pipeline.js         Validación, duplicados, emparejamiento A/B, Vendor ID, Leg ID, colisiones y mapeo
src/parser/fields.js           Reglas por campo (nombre, MRN, direcciones, teléfonos, tags, etc.)
src/parser/dates.js            Fechas y horas
src/parser/pasajeros.js        Catálogo maestro de Pasajeros
src/catalog-store.js           Catálogo en DynamoDB (o en memoria para pruebas) y contador de Leg ID V2
src/catalog-session.js         Equipo recordado (cookie firmada) y límite de intentos
src/catalog-migrations.js      Migración de llaves al prefijo NCTD
scripts/migrate-mrn-prefix.js  Script de la migración (ensayo por defecto, --apply para escribir)
src/parser/csv-export.js       CSV con BOM UTF-8
src/routes/api.js              API REST
locales/                       Textos en español e inglés
views/index.ejs                Página
public/                        CSS, JS del navegador y logo
test/                          Pruebas (fixtures/ contiene la matriz TC v2.0)
```

## API

| Método | Ruta | Uso |
| --- | --- | --- |
| POST | `/api/uploads/viajes` | Carga Viajes (campo `file`) |
| POST | `/api/uploads/pasajeros` | Carga Pasajeros (campo `file`) |
| POST | `/api/uploads/:uploadId/trip-date` | `{ "newDate": "YYYY-MM-DD" }` vista previa con la fecha cambiada |
| POST | `/api/jobs` | `{ viajesUploadId, pasajerosUploadId?, newTripDate? }` procesa (en modo base de datos, con `X-Catalog-Key` y sin `pasajerosUploadId`) |
| GET | `/api/jobs/:jobId/output` | Descarga Output |
| GET | `/api/jobs/:jobId/pasajeros` | Descarga Pasajeros actualizado |
| GET | `/api/jobs/:jobId/invalid-trips` | Descarga Invalid Trips |
| GET | `/api/jobs/:jobId/search?q=` | Busca en First Name, Last Name y Tobi MRN |
| GET | `/api/catalog/status` | Modo del catálogo (`csv` o `dynamodb`) y tabla |
| GET | `/api/catalog` | Catálogo de la base de datos (encabezado `X-Catalog-Key`) |
| POST | `/api/catalog/import` | Importa un CSV de Pasajeros a la base de datos (campo `file`, `X-Catalog-Key`) |
| GET | `/api/catalog/export` | Respaldo CSV de la base de datos (`X-Catalog-Key`) |
| POST | `/api/jobs/:jobId/catalog` | Guarda el resultado: pasajeros nuevos y rango de Leg ID V2 (`X-Catalog-Key` o cookie) |
| POST | `/api/catalog/session` | `{ key }` recuerda este equipo 60 días (cookie `nctd_catalog`) |
| DELETE | `/api/catalog/session` | Olvida este equipo |
| GET | `/healthz` | Estado, versión de reglas y modo del catálogo |

## Notas

- **Extensión `.csv` en minúsculas:** todos los CSV de salida la usan porque TOBI no reconoce `.CSV`.

- **Datos personales:** los archivos cargados y los resultados viven solo en memoria y se descartan a las 2 horas. No se escriben en disco. En modo base de datos, el catálogo (nombre, MRN y teléfono) se guarda en DynamoDB, que lo cifra en reposo.
- **Identificadores (reglas v2.0.0):** Vendor ID `{Client ID}{YYYYMMDD}{HHMM}[PCA]` y Leg ID `{Vendor ID}{A|B}`, solo letras y números. Son determinísticos: reprocesar el mismo archivo da los mismos IDs, sin registro ni secuencias. Una colisión o un emparejamiento ambiguo bloquea la exportación de Output.
- **Catálogo maestro de Pasajeros (regla CATALOG-001):** sube cada día el `NCTD_Passengers_<AAAAMMDD>_UPDTD.csv` del día anterior. Si el pasajero ya está en el catálogo, First Name, Last Name y Primary Phone se toman de ahí y nunca cambian, para no crear alias en TOBI. Los pasajeros nuevos, incluidos los acompañantes (`82475PCA`), se agregan al final con los datos del primer viaje en que aparecen (sin teléfono: `8584020500`, desde la v2.8.2; antes `9876543210`). Al subir un catálogo, las filas que todavía tengan `9876543210` cambian a `8584020500` (regla CATALOG-PHONE-MIGRATION-001) y el resumen muestra cuántas cambiaron. Si no se sube el catálogo, la App avisa que todos se trataron como nuevos.
- **Leg ID V2 consecutivo (regla LEG-ID-V2-SEQUENTIAL-001, v2.8.0):** la casilla "Asignar números consecutivos a Leg ID V2" reemplaza el Leg ID V2 de cada viaje del Output por `L000001`, `L000002`… en el orden del archivo, empezando en el número del campo "Iniciar en" (1 por defecto). Para no repetir números en TOBI, cada archivo debe empezar en el número siguiente al último del anterior; el aviso de exportación muestra con cuál seguir. Vendor ID, Leg ID, Tobi MRN, Pair Status y el catálogo no cambian. Si la numeración pasara de `L999999`, el Output no se genera (`LEG_ID_V2_SEQUENCE_OVERFLOW`).
- **Acompañantes (reglas v2.7.0 y v2.7.1):** PCA y COM son identidades distintas; COMP se trata como COM. Tobi MRN, Vendor ID y Leg ID usan `PCA` o `COM` sin guiones (`3333PCA`, `3333COM`, `…COMA`). El First Name lleva `-PCA` o `-COM` una sola vez y el Last Name no lleva sufijo (`LOPEZ,MARIA` PCA → `LOPEZ` / `MARIA-PCA`). Un PCA nunca se empareja con un COM. Si el manifiesto trae sufijos viejos (`ALLOUCHE COMPANION,DEANNE - PCA`), se quitan una vez. Al subir un catálogo, las filas de acompañantes con el formato anterior se corrigen (CATALOG-NAME-MIGRATION-003). Los catálogos generados antes de la v2.7.0 se descartan y el catálogo se regenera desde el manifiesto del 23 de octubre.
- **Prefijo NCTD en Tobi MRN (MRN-PREFIX-001, v2.11.0):** Tobi MRN empieza con `NCTD`: Client ID 1365 da `NCTD1365`, `NCTD1365PCA` o `NCTD1365COM`. Un Client ID que ya empieza con NCTD no lo recibe dos veces. Vendor ID, Leg ID, Leg ID V2 y el emparejamiento no cambian. Las MRN del catálogo que no tienen el prefijo lo reciben al leerse (CATALOG-MRN-PREFIX-MIGRATION-001), así los pasajeros conocidos se siguen reconociendo; ver "Migrar la tabla al prefijo NCTD".
- **Fecha y hora en columnas separadas (DATE-TIME-SPLIT-001, v2.10.0):** después de `Dropoff Time` el Output lleva `Pickup Time Only`, `Pickup Date Only`, `Dropoff Time Only` y `Dropoff Date Only` (37 columnas en total). Las horas usan `HH:mm`, hora militar sin segundos (`12:00`, `09:00`), y las fechas `MM/DD/YYYY` (`12/24/2026`), como pide TOBI (con segundos rechazó las filas con `Pickup DateTime Invalid`). Las fechas salen de la fecha efectiva del viaje, así que también cambian con "Cambiar la fecha"; las horas salen de PUTime y DOAppt. Si DOAppt viene vacío, las dos columnas de Dropoff quedan vacías, igual que `Dropoff Time`. Trip Date, Pickup Time y Dropoff Time no cambian.
- **Leg ID V2 (regla experimental LEG-ID-V2-EXPERIMENTAL-001, v2.6.0):** el Output lleva la columna `Leg ID V2` después de `Leg ID`. En clientes (CLI) copia el Leg ID; en acompañantes (PCA, COM, COMP) copia el Vendor ID. Vendor ID, Leg ID, Tobi MRN y Pair Status no cambian. La casilla "Modo experimental Leg ID V2 (solo TOBI Stage)" activa el modo `TOBI_INDEPENDENT_LEGS_V2`: con ella, un Leg ID V2 repetido o inválido bloquea el Output; sin ella solo se avisa. El archivo Output es el mismo en los dos modos; en TOBI Stage se elige Leg ID V2 como identificador del tramo. No se usa en PROD.
- **Apodos en Client Name (regla CLIENT-NAME-NICKNAME-001, v2.8.1):** un apodo entre `( )`, `[ ]`, `" "` o `“ ”` se quita del nombre junto con sus delimitadores, porque TOBI usa el nombre como llave y el apodo crearía alias. `MATTHEWS,SCOTT  (MICHAEL)` queda como `MATTHEWS` / `SCOTT`, y el apodo se agrega al final de Booking Notes como `Nickname: MICHAEL`. Las comillas simples no se tocan (`O'BRIEN`). Si el nombre queda vacío, la fila va a Invalid Trips, que muestra el nombre original. **Desactivada desde la v2.17.0 (CLIENT-NAME-AS-RECEIVED-001):** el nombre se procesa tal cual llega. `DURFEY,ANDREW (DREW)` da `DURFEY` / `ANDREW (DREW)`, `MATTHEWS,SCOTT  (MICHAEL)` da `MATTHEWS` / `SCOTT (MICHAEL)` y Booking Notes ya no recibe `Nickname: ...`. Se sigue separando en la primera coma, quitando espacios repetidos y agregando `-PCA` / `-COM` a los acompañantes. `DOE,(JANE)` ya es válido, con First Name `(JANE)`.
- **Pickup Gate Code (GATE-CODE-002, v2.18.0):** el código de reja sale de Comments. Se reconoce `GATE CODE <código>` (`GATE CODE #7444` → `7444`) y también `GATE #<código>`, `GATE: <código>`, `GATE NO. <código>` y `GATE NUMBER <código>` (`GATE #0605 -GO THROUGH...` → `0605`). En la segunda forma el código debe tener al menos un dígito, así `GATE BY TRANSIT CENTER` o `GATE OFF LONGHORN` no dan nada. Gana la primera forma que aparezca en el orden de `field_rules.pickup_gate_code.patterns`. El código es texto y conserva los ceros a la izquierda (`023`, `0605`); si se abre el CSV en Excel o Numbers, esos programas lo muestran como número (`23`).
- **Caracteres especiales en direcciones (regla SOURCE-SPECIAL-CHARS-001, v2.5.0; desde la v2.8.1 ya no aplica a Client Name):** antes de validar se quitan `( ) [ ]` de PUAddress, PUCity, PUZipcode, DOAddress, DOCity y DOZipcode, y el texto de adentro se conserva (`200 MISSION AVE (STE 5)` → suite `STE 5`).
- **Suite de PUAddress y DOAddress (ADDRESS-SUITE-002, v2.12.0):** un número suelto al final también es la suite cuando la calle no termina en un sufijo en inglés, como en los nombres en español: `2245 CAMINO VIDA ROBLE 100` → `2245 CAMINO VIDA ROBLE` y suite `100` (lo mismo con `444 N EL CAMINO REAL 81` y `3625 VISTA OCEANA 13`). Se pide que la dirección empiece con número de casa, que la calle tenga al menos 2 palabras y que la última no sea de carretera (`HIGHWAY 101`, `STATE ROUTE 78` quedan completas). Una unidad pegada a su palabra lleva espacio: `UNIT100` → `UNIT 100`, `SUITE100` → `SUITE 100`, `SPC131` → `SPC 131`. La palabra y el número se dejan como vienen en el origen; `#21` y las unidades ya separadas no cambian. Los parámetros viven en `field_rules.address_secondary`.
- **Letra suelta al final (ADDRESS-SUITE-003, v2.13.0):** una sola letra al final de la dirección es la suite: `3300 VISTA WAY A` → `3300 VISTA WAY` y suite `A` (lo mismo con `1622 BROADWAY A` y `1259 NATOMA WAY C`). No se separan `N`, `S`, `E` ni `W`, porque son direcciones cardinales del nombre de la calle (`2732 LOKER AVE W` queda completa). Tampoco se separa cuando la calle es solo el tipo de vía y la letra es su nombre (`100 AVENUE C`), cuando la última palabra es de carretera (`OLD HWY A`) o cuando no hay número de casa. Los parámetros viven en `field_rules.address_secondary.standalone_trailing_unit.trailing_letter`.
- **Dos formatos de encabezado para Viajes (HEADER-PROFILES-001, v2.14.0):** la App acepta el encabezado estándar de 29 columnas (`Client Name, Client ID, TripDate, PUTime` … `Run Name`) y el de CFS de 19 columnas que NCTD envía desde el 20 de noviembre (`Client  Name, Client ID #, Date, Time, PU ADDRESS` … `Notes`). Reconoce el formato sola; el usuario sube el archivo como siempre. Los encabezados se comparan solo por letras y números, sin importar mayúsculas, espacios ni signos. En el formato CFS, cada encabezado se lee como su columna estándar (`Client ID #` → `Client ID`, `Date` → `TripDate`, `Time` → `PUTime`, `DR Appt.` → `DOAppt`, `Notes` → `Comments`…). `Run Name` viene en una columna sin encabezado cuya posición cambia (T el 20 de noviembre, AB el 24): es la primera columna sin encabezado que tiene valores. Las 9 columnas que el formato CFS no trae (`Assisted`, `NoClients`, `PULat`, `PULon`, `DOLat`, `DOLon`, `Subtype`, `FareType`, `CashTck`) se leen vacías. Si el encabezado no corresponde a ninguno de los dos formatos, la carga se rechaza con `UNKNOWN_HEADER_FORMAT`, que nombra las columnas que faltan respecto al formato más parecido. Los formatos viven en `source_header_profiles`; para aceptar uno nuevo se agrega otro perfil en `alternate_profiles`.
- **Casillas de Leg ID V2 ocultas (UI-LEG-ID-V2-HIDDEN-001, v2.14.0):** las casillas "Modo experimental Leg ID V2" y "Asignar números consecutivos a Leg ID V2" ya no se muestran al usuario. Su función sigue en la App: la API acepta `legIdV2Mode` y `legIdV2Sequential`, y para mostrarlas otra vez basta cambiar `user_interface.leg_id_v2_controls.visible` a `true` en las reglas. Con las casillas ocultas tampoco se muestra la línea "Modo estándar" en el aviso de exportación.
- **Tarjetas del resumen:** el número de cada tarjeta queda al fondo, así los números de una misma fila quedan alineados aunque el texto de la tarjeta ocupe varias líneas.
- **Tarifa para viajes que no son PCA/COM (FARE-DEFAULT-001, v2.15.0):** después de "Cambiar la fecha de los viajes" está la casilla "Aplicar la siguiente tarifa a todos los viajes que no sean PCA/COM $", apagada por defecto, con una caja de tarifa que trae 6 y se puede editar. Si está encendida al presionar "Procesar la información", cada viaje de cliente (no PCA, no COM) cuyo `Amount` viene vacío (o sin número) o en 5 recibe esa tarifa en `Booking Fare`; `Amount` 0 se respeta (`Booking Fare` 0), cualquier otro valor se conserva, y PCA y COM nunca cambian. El 5 se compara como número (5, 5.00 y $5 son lo mismo) y vive en `replace_amounts`. **Desde la v2.16.0 (FARE-DEFAULT-002)** la casilla dice "Aplicar la siguiente tarifa a todos los viajes que no sean PCA $": solo PCA queda fuera y conserva la tarifa que da su `Amount` (0 en todos los manifiestos recibidos); los viajes COM y COMP siguen la misma lógica que CLI. La clase que queda fuera vive en `excluded_passenger_classes`. Apagada, el Output es igual que en la v2.14.0. La tarifa debe ser un número de 0.01 a 999.99 con máximo 2 decimales; si no, la App no procesa y muestra `INVALID_DEFAULT_FEE`. El resumen muestra cuántos viajes recibieron la tarifa. Los valores por defecto y los límites viven en `field_rules.booking_fare.default_fee_option`; la API recibe `applyDefaultFee` y `defaultFee`.
- **Scroll de la página:** las tablas ya no se redibujan solas cada vez que vuelven a verse (`autoResize: false` de Tabulator) y el navegador no ancla el scroll a sus filas (`overflow-anchor: none`); así, al subir desde el final de la página ya no rebota hacia los resultados. Las tablas visibles se redibujan al cambiar el tamaño de la ventana.
- **Client Name (regla CLIENT-NAME-FORMAT-001, v2.4.0):** debe venir como `APELLIDO,NOMBRE`. Si no trae coma, o le falta el apellido o el nombre, la fila va a Invalid Trips con `INVALID_CLIENT_NAME_FORMAT` y el resto del archivo se exporta normal.
- **Acompañantes (PCA, COM, COMP; reglas v2.3.0, reemplazadas por la v2.7.0):** el First Name se deja tal cual, sin `" - PCA"`, y el Last Name termina en `" COMPANION"` una sola vez. `PCA` se conserva solo en Tobi MRN, Vendor ID y Leg ID (`PCAA`/`PCAB`). Si el manifiesto o un catálogo anterior trae `"DEANNE - PCA"`, se corrige a `DEANNE` (migración CATALOG-PCA-FIRSTNAME-MIGRATION-001) y el resumen muestra cuántos acompañantes se corrigieron.
- **Lectura de XLSX:** se usa ExcelJS. SheetJS no se usa porque la versión publicada en npm (0.18.5) tiene vulnerabilidades sin corregir.
- **Sin autenticación de usuarios:** pensada para uso interno. En modo base de datos, leer o cambiar el catálogo y procesar piden la clave `CATALOG_ACCESS_KEY` (o la cookie de un equipo recordado); en modo CSV no hay clave.
