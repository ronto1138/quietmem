# quietmem para quien usa Claude Desktop

[English](claude-desktop.md)

Esta guía es para quien platica con Claude en la **app de escritorio** (o en claude.ai) y no usa Claude
Code. Al terminar, Claude en Desktop va a poder:

- empezar cada conversación sabiendo la fecha de hoy y tus notas fijas (`get_context`);
- buscar lo que hablaste en conversaciones anteriores (`search_memory`, `recall_memory`);
- guardar las decisiones y los datos que valga la pena conservar (`save_memory`), para que la siguiente
  conversación los encuentre.

Todo se queda en tu computadora: la base de datos, el modelo que convierte texto en vectores y tus
conversaciones. No necesitas llaves de API.

**Por qué hay que configurarlo:** Desktop guarda tus conversaciones en la nube y no tiene ganchos
(*hooks*), así que no recuerda nada por sí solo. quietmem le da a Claude herramientas para pedir memoria,
y un importador para tus conversaciones pasadas.

Toma unos 20 minutos. Vas a pegar comandos en una terminal: **Terminal** en macOS, **PowerShell** en
Windows.

---

## 1. Instala los tres requisitos

| Qué | Para qué | Dónde |
|---|---|---|
| **Node.js 20 o más nuevo** | corre quietmem | https://nodejs.org (el instalador LTS) |
| **Docker Desktop** | corre la base de datos (Postgres con pgvector) | https://www.docker.com/products/docker-desktop |
| **Ollama** | convierte texto en vectores, en tu máquina | https://ollama.com |

Abre Docker Desktop y Ollama una vez después de instalarlos, para que queden corriendo. Luego revisa:

```bash
node --version      # v20 o más
docker --version
ollama --version
```

## 2. Instala quietmem y el modelo de vectores

```bash
npm install -g quietmem
ollama pull nomic-embed-text:v1.5
```

## 3. Levanta la base de datos

Necesitas una contraseña. Solo protege una base que escucha en tu propia máquina (`127.0.0.1`), pero usa
una aleatoria de todos modos; los comandos la generan.

**macOS / Linux:**

```bash
cd "$(npm root -g)/quietmem"
export QUIETMEM_DB_PASSWORD="$(openssl rand -hex 16)"
docker compose up -d
export QUIETMEM_DATABASE_URL="postgresql://quietmem:${QUIETMEM_DB_PASSWORD}@localhost:5433/quietmem"
echo "$QUIETMEM_DATABASE_URL"   # guarda esta línea en un lugar seguro: la usas en el paso 5
```

**Windows (PowerShell):**

```powershell
cd "$(npm root -g)\quietmem"
$pw = -join ((48..57) + (97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$env:QUIETMEM_DB_PASSWORD = $pw
docker compose up -d
$env:QUIETMEM_DATABASE_URL = "postgresql://quietmem:" + $pw + "@localhost:5433/quietmem"
$env:QUIETMEM_DATABASE_URL   # guarda esta línea en un lugar seguro: la usas en el paso 5
```

La base se vuelve a levantar sola con Docker. Si abres otra terminal después, define otra vez
`QUIETMEM_DATABASE_URL` antes de correr comandos de `quietmem` (o agrégala a tu perfil de la terminal).

## 4. Configura quietmem

En la misma terminal:

```bash
quietmem setup
quietmem doctor
```

`setup` crea `~/.quietmem/config.json`, las tablas y un índice (vacío, por ahora). `doctor` debe mostrar
todo en `ok`. Si falla la línea de la base, Docker no está corriendo o la URL está mal; si falla la del
*embedder*, Ollama no está corriendo.

## 5. Conéctalo a Claude Desktop

1. Abre `claude_desktop_config.json` en un editor de texto. Si no existe, créalo:
   - **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
   - **Windows:** `%APPDATA%\Claude\claude_desktop_config.json` (pega esa ruta en la barra de direcciones
     del Explorador de archivos). Aplica también a la versión de la Microsoft Store.

   En versiones anteriores de Desktop también se abre desde **Settings → Developer → Edit Config**.
2. Agrega una entrada `quietmem` dentro de `mcpServers` (sin borrar lo que ya haya). Reemplaza
   `postgresql://…CHANGE_ME…` por la línea que guardaste en el paso 3.

**macOS / Linux:**

```json
{
  "mcpServers": {
    "quietmem": {
      "command": "quietmem",
      "args": ["mcp"],
      "env": {
        "QUIETMEM_DATABASE_URL": "postgresql://quietmem:CHANGE_ME@localhost:5433/quietmem",
        "QUIETMEM_PROJECT": "desktop"
      }
    }
  }
}
```

Si Desktop no encuentra `quietmem`, pon en `command` la ruta completa que imprime `which quietmem`.

**Windows:** Desktop no ejecuta los atajos `.cmd` de npm, así que hay que llamar a Node directamente.
`npm root -g` te dice la carpeta (casi siempre `C:\Users\<tu usuario>\AppData\Roaming\npm\node_modules`).
En JSON usa diagonales normales `/` (o duplica las invertidas `\\`):

```json
{
  "mcpServers": {
    "quietmem": {
      "command": "C:/Program Files/nodejs/node.exe",
      "args": ["C:/Users/<tu usuario>/AppData/Roaming/npm/node_modules/quietmem/bin/quietmem.js", "mcp"],
      "env": {
        "QUIETMEM_DATABASE_URL": "postgresql://quietmem:CHANGE_ME@localhost:5433/quietmem",
        "QUIETMEM_PROJECT": "desktop"
      }
    }
  }
}
```

3. **Cierra Claude Desktop por completo** y ábrelo de nuevo. Cerrar la ventana no basta: en macOS usa
   Claude → Quit (⌘Q); en Windows, clic derecho en el ícono de Claude en la bandeja (junto al reloj) → Salir.
4. Revisa que cargó: en **Settings → Plugins** debe aparecer `quietmem` en *Local MCP servers*, con sus
   cuatro herramientas: `get_context`, `recall_memory`, `search_memory` y `save_memory` (en versiones
   anteriores aparece en **Settings → Developer**).

Si no aparece o marca error, casi siempre es una de estas: un error en el JSON (una coma o unas comillas
de más o de menos), una ruta equivocada en `args`, la URL mal copiada, o Docker apagado. Para revisar el
JSON: `node -e "JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'))" <ruta del archivo>` no
imprime nada si está bien.

`QUIETMEM_PROJECT` es la etiqueta que reciben las notas que guardes desde Desktop. Usa una para todo
Desktop, o una por proyecto si los quieres separados (ver el paso 8).

**Sobre la contraseña:** Desktop no lee el perfil de tu terminal, así que la URL de la base queda escrita
en `claude_desktop_config.json`. No compartas ese archivo. La base solo acepta conexiones desde tu propia
computadora.

## 6. Dile a Claude que lo use

Claude usa las herramientas cuando se lo pides. Ve a **Settings → Your Claude → Instructions** (en
versiones anteriores: **Settings → Profile**, preferencias personales), agrega esto y da clic en
**Save changes**:

> Al empezar cada conversación, llama a get_context de quietmem. Si me refiero a algo de antes que no
> tienes, usa search_memory. Cuando decidamos algo que valga la pena conservar, y antes de terminar,
> guárdalo con save_memory como un resumen breve que se entienda solo.

Si solo quieres memoria en cierto trabajo, pon ese mismo texto en las instrucciones de un **Proyecto** de
Desktop en lugar del perfil.

La primera vez que Claude use cada herramienta, Desktop te pide permiso («Claude wants to use Get context
from quietmem»). Elige **Always allow**. Te lo pedirá una vez por herramienta.

**Usa el chat, no la vista Code.** Desktop tiene dos vistas, que se cambian con los íconos de arriba a la
izquierda: el chat (la burbuja) y **Code** (`</>`). La vista Code es Claude Code: muestra un panel
*Environment* y la opción *Choose folder…*, y no usa esta configuración (ver el final de la guía).

## 7. Trae tus conversaciones pasadas (opcional, recomendado)

Tus conversaciones anteriores solo están en la nube. Para poder buscarlas:

1. **Antes de importar**, decide la etiqueta. Por defecto quedan como `claude-ai`. Para que queden con la
   misma etiqueta que tus notas de Desktop (más simple para la privacidad, paso 8), agrega esto a
   `~/.quietmem/config.json`:

   ```json
   "import": { "claudeAi": { "project": "desktop" } }
   ```

2. En claude.ai (o en Desktop): **Settings → Privacy → Export data**. Te llega un correo con un enlace a un
   `.zip`.
3. Descomprímelo. Adentro hay un `conversations.json`.
4. En una terminal, con `QUIETMEM_DATABASE_URL` definida como en el paso 3:

```bash
quietmem import claude-ai ~/Downloads/carpeta-del-export
quietmem tf
```

`import` convierte cada conversación en un archivo dentro de `~/.quietmem/imports/claude-ai/` y lo
indexa. `tf` actualiza las estadísticas de palabras con que quietmem decide qué es relevante. Repite los
dos cuando bajes un export más nuevo: solo se indexa lo que cambió.

## 8. Privacidad y ajustes

Todo en `~/.quietmem/config.json`:

- **`recall.private`**: etiquetas que solo se recuerdan en una conversación con esa misma etiqueta. Si lo
  que hablas en Desktop es personal y también usas quietmem en otro lado (Cursor, Claude Code), agrega
  `"desktop"`. Ojo: si tus importaciones se quedaron como `claude-ai` y la marcas privada, tampoco se ve
  desde Desktop (cuya etiqueta es `desktop`); por eso el paso 7 sugiere una sola etiqueta.
- **`recall.entities`**: nombres que te importan (clientes, productos, personas). El recuerdo automático
  (`recall_memory`) se queda callado si tu mensaje no nombra algo que conoce; agregarlos lo hace útil.
- **`context.files`** y **`context.timezone`**: archivos de texto que `get_context` le entrega a Claude al
  empezar cada conversación (por ejemplo, una nota con quién eres y en qué trabajas) y tu zona horaria
  (como `"America/Bogota"`). Ver [configuration.md](configuration.md).
- **Borrar:** `quietmem forget --project <etiqueta>` borra lo indexado de una etiqueta. Borra también
  `~/.quietmem/imports/claude-ai/` o `~/.quietmem/notes/`, o el siguiente barrido lo vuelve a indexar.

`save_memory` rechaza texto que parezca una llave, un token o una contraseña.

## 9. Pruébalo

Abre una conversación nueva en el chat de Desktop y escribe:

> ¿Qué fecha es hoy, y qué recuerdas sobre <un tema que hayas hablado antes>?

Claude debe usar `get_context` y luego `search_memory`. Después pídele que guarde algo:

> Guarda esto: prefiero los reportes de avance los lunes, cortos, con los bloqueos primero.

Abre otra conversación y pregunta por los reportes de avance. Debe encontrar la nota.

## Lo que no hace

- No lee tus conversaciones de Desktop mientras ocurren. Lo que no se guarde con `save_memory` solo entra
  cuando importas un export más nuevo (paso 7).
- Claude decide cuándo usar las herramientas. La instrucción del paso 6 lo hace confiable, no infalible.
  Si se le olvida, dile «revisa tu memoria».
- La vista **Code** de Desktop es Claude Code. Ahí se usan los ganchos:
  `quietmem install claude-code --write`.

## Desinstalar

Quita la entrada `quietmem` de `claude_desktop_config.json` y sigue [Uninstall](../README.md#uninstall).
