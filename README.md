# Unreal Studio — OpenCode Multi-Bot IDE (UE 5.9 + Blender 5.3)

Lokální Windows aplikace ("Cursor pro vývoj her") postavená nad:
- **UE 5.9 nativním MCP** (`http://127.0.0.1:8000/mcp` + `AllToolsets` + `bEnableToolSearch`)
- **Blender 5.3 + `mcp-for-blender`** (`uvx mcp-for-blender`) + podpora `EL4CTEO/blender-skills`
- **Kimodo Local Text-to-Motion** (`http://localhost:8094/` — 30 FPS GLB animace + `kimodo-gpu` Vulkan zámek)
- **NVIDIA Free Developer API (NIM / Nemotron)** (`https://integrate.api.nvidia.com/v1` — funguje jak přes OpenCode, tak napřímo bez OpenCode!)
- **OpenCode Server / CLI** (volba libovolného modelu pro každého bota zvlášť!)
- **Virtual Studio Bus & Pre-Compile Gate** (Grok Bot styl: sdílená tabule s `@mentions`, zámky na assety a povinný pre-compile handshake)

## Spuštění (Windows)
```powershell
npm install
npm run build
npm start
```
Nebo dvojklikem na `launch-studio.cmd`.

## Testy
```powershell
npm test
```

## Propojení s OpenCode (volitelně i mimo GUI)
1. Nainstaluj OpenCode: `npm install -g opencode-ai`
2. V aplikaci otevři **Settings**:
   - Vyber složku svého UE 5.9 projektu (`.uproject`)
   - Klikni **Start OpenCode**
   - Klikni **Export opencode.json do UE projektu**
3. Tím dostane všech 6 botů (`director`, `cpp-dev`, `bp-tech`, `blender-artist`, `level-env`, `qa-playtest`) přímý přístup na:
   - `http://127.0.0.1:43100/mcp/studio/<botId>` — sdílená komunikace, úkoly, zámky, Pre-Compile Gate
   - `http://127.0.0.1:43100/mcp/ue/<botId>` — hlídaná proxy před UE 5.9 MCP (blokuje kolize a kompilaci bez povolení, přidává HU03 error hints)
   - `uvx mcp-for-blender` — tvůj existující Blender MCP

## Dobrovolná podpora

Používání Unreal Studio je dobrovolné a není nutné nic platit. Pokud chcete projekt podporit, můžete použít Revolut:

**Revolut odkaz:** https://checkout.revolut.com/pay/705ed7f4-ea0f-405f-912a-c41ac70b7030

Podpora je dobrovolná a neovlivňuje dostupnost projektu.

## Licence a veřejné vydání

Projekt je licencovaný pod licencí MIT; viz soubor [`LICENSE`](LICENSE). Autor by měl před veřejnou publikací doplnit údaj o držiteli autorských práv namísto zástupného textu.

## Soubory a lokální údaje

- API klíče a lokální konfigurace se ukládají mimo zdrojový adresář projektu do uživatelského data dir `~/.unreal-studio`.
- Nesdílejte soubory `studio-config.json`, `studio.db`, `studio-store.json`, exporty OpenCode ani vlastní úložiště mluvených dat.
- Před prvním publikovaným commitem zkontrolujte Git diff a seznam ignorovaných souborů, zejména složky `node_modules`, `dist` a `dist-electron`.
