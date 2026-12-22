# bedrock-smart-bot

![Verified](https://img.shields.io/badge/Verified-%E2%9C%85-2ea44f)

Multi-bot Minecraft Bedrock client. Discord se full control, RakNet + NetherNet smart switch.
Node **24+** chahiye (`bedrock-protocol` 3.61), install ke time `git` bhi (prismarine-xbox-services GitHub se aata hai).

## Setup
```
cp .env.example .env     # DISCORD_TOKEN (+ DISCORD_GUILD_ID) bharo
npm install
npm start                # supervisor: crash pe auto-restart
npm test                 # offline checks (cycle logic, swap, 26.70 override)
```
Discord bot invite karte time scopes: `bot` + `applications.commands`, aur Developer Portal me **Message Content Intent** ON karo.

## Role se access (kaun bot chala sakta hai)
`.env` me `DISCORD_CONTROL_ROLE_ID=` me role ki ID daalo (kai role: `111,222`). Role ID: Discord me Developer Mode ON, Server Settings > Roles > role pe right click > Copy Role ID.
- Bina role wale: slash command pe ⛔ message, suggestions (autocomplete) khali, season channel me likha message bot tak nahi jata (⛔ reaction).
- Khali chhodo to pehle jaisa: server ka har member chala sakta hai (start pe warning aati hai).
- Role badalne ke baad bot restart karo.

## Commands
| Command | Kaam |
|---|---|
| `/newseason name` | naya bot banata hai aur **is channel** se bind karta hai (unlimited bots, har ek ka alag channel) |
| `/login [name]` | **Sirf Microsoft login** (server join nahi). Is channel ko season se link kar deta hai - channel pehle se linked nahi hai to `name` daalo, season ban ke yahin link ho jayega. Login ke turant baad env-string file log channel me aati hai |
| `/join address [port]` | server join (default port 19132). Pehli baar Microsoft login link channel + log channel me aata hai |
| `/leave` | server chhodta hai |
| `/setlogchannel` | is channel me logs: login link, transport swap, errors |
| `/guiclick action slot` | `action:gui` = khule GUI ka slot click, `action:inv` = inventory item use (0-8 hotbar, 9-35 pehle hotbar me move). GUI khula ho par content slow aa raha ho to 3s tak khud wait karta hai. Slot suggestions me asli item naam aate hain |
| `/setguilog` | Saare seasons ke bots ki GUI info is channel me (sirf named slots + slot number, colour code/emoji hata ke) |
| `/guilog on|off [session]` | GUI info printing on/off (saare seasons ya ek season) |
| `/refresh [session]` | Bot mar gaya ho to respawn (death-screen request, server na bole to client-ready), khula GUI ho to close. Zinda bot + koi GUI nahi = kuch nahi karta |
| `/removeseason` | delete a season |
| `/seasons` | **Dashboard embed**: total / online / offline + combined uptime; har season ka account name, server (+transport, version), proxy (location + ip:port, password kabhi nahi), uptime, channel. Log boxes ke footer me bhi account • server • proxy • uptime aata hai; disconnect pe "Session uptime" dikhta hai |
| `/sc set user cmd action x y z [block]` | **Chat trigger** - **season-wise**: jis season ke channel me `/sc set` chalaya, wahi bot us sc pe chalta hai (doosre seasons pe nahi). Kai sc ek saath saved ho sakte hain; same season+user+cmd dobara = update. `user` = Minecraft username, `cmd` = game-chat command (plain text, "/" se shuru nahi). `action:click` = (x y z) block pe right-click; **x y z khali chhodo to bot jahan dekh raha hai wahi click karta hai (aim-click)** - bot ke paas world map nahi, isliye nazar ki seedh me 5 block tak ek-ek block khali haath se click karke dekhta hai aur jis block ne server se response diya wahi target (hotbar me ek slot khali chahiye; kaam ke baad purana slot wapas). Aim set karne ke liye bot ko block ki taraf dekhne do (jaise /tpahere se) (lever / trapdoor / door / button / chest / spawner). `action:place` = inventory ka `block` (suggestions me bot ke inventory ke items) place karta hai. `.auth_cache/sc.json` me list save hoti hai, restart ke baad khud load hoti hai |
| `/sc run action x y z [block]` | Wahi action **abhi ek baar**, JSON me **save nahi** hota - chest / spawner jaisi one-time access ke liye. Season ke channel me chalao (ya sirf ek season ho). Container khule to result box me "GUI khula" aata hai, phir `/guiclick` / gui log se slots |
| `/sc del [sc]` | saved sc delete. `sc` option me naam suggest hote hain (`user → cmd · action @ x y z`, + "Sabhi"); sirf ek saved ho to option khali chhod sakte ho |
| `/onjoin add|list|del` | Server join / reconnect ke baad apne aap command, inventory item use, GUI click. Details neeche |
| `/sync on|off|status [bots]` | Seasons ko jodo (`bots:all` ya `bot1,bot3`) - ek ke channel ka command sab synced bots par chalta hai. Details neeche |

## /onjoin - join hote hi apne aap
- `/onjoin add cmd:/server survival time:3s` - command ya chat.
- `/onjoin add inv:0 gui:13 time:3s` - inventory slot 0 ka item use, GUI khulne par slot 13 click. Sirf `gui:` bhi chalta hai (menu ke andar menu).
- `/onjoin list`, `/onjoin del step:` (suggestions + "Sabhi").
- Har season ka apna list (max 10), restart ke baad bhi. `time` = pichhle kaam ke baad (pehla: join ke baad), default 3s.
- GUI 5s me na khule to ⏳ message aata hai, par bot wait karta rehta hai aur GUI khulte hi click bhejta hai (5 min tak khula hi na to fail, aage ke kaam ruk jate hain). Normal me har join / reconnect par 3s (apna `time`) baad chalta hai. Bot 5 min me 3 baar rejoin ho chuka ho to uske baad har 2 minute me ek baar (rukta nahi). Bot server me ruk jaye to kaam wahin khatam.
- `/sync` on ho to `add` / `del` synced bots par bhi.

## Rang wale box
Command reply, sync, result aur log messages box me aate hain (hara = hua, lal = error, peela = dhyan do, gulabi = sync). Game chat plain rehta hai.

## /sync - ek command, sab bots
- `/sync on` (bots khali) - dropdown khulta hai, jitne bots chahiye tick karo; jo tick hain wahi group. Ek hi naam do to bhi yahi dropdown khulta hai.
- `/sync on bots:all` ya `bots:bot1,bot3` - group banata hai (dobara `on` = aur bots add). `all` = abhi jo seasons hain; baad me bana season khud nahi judta.
- `/sync off` - poora band. `/sync off bots:bot2` - sirf bot2 hata. 2 se kam bache to sync band.
- `/sync status` - kaun synced hai.
- **Sync hota hai:** `/join`, `/leave`, `/guiclick`, `/refresh`, `/sc set`, `/sc run`, `/sc del`, `/onjoin`, aur season channel me type kiya har message (`/cmd` aur normal chat dono).
- **Sync nahi hota:** `/newseason`, `/login`, `/removeseason`, `/setlogchannel`, `/setguilog`, `/guilog`, `/seasons`.
- `session:` option doge to command sirf usi bot par chalega. Season ke bahar wale channel se chala command sync nahi hota.
- Saathi bot ka result uske apne channel me, saath me "🔗 sync: bot1 se aaya". Offline bot skip hota hai aur bataya jata hai (`/join` / `/leave` offline par bhi chalte hain).
- `/sc set` synced ho to har bot ke liye alag copy save hoti hai (offline bot ki bhi); `/sync off` ke baad bhi ye copies rehti hain. `/sc del` wahi user+cmd saare synced bots se hatata hai ("Sabhi" = synced bots ke saare sc). x y z khali ho to har bot apni nazar wala block click karta hai.
- `/join`: bots 3-3 second ke gap se judte hain. Jis bot ka proxy pehle se saved hai wo apna hi use karta hai; baaki command wala proxy (ya direct).
- `/guiclick slot:5` har bot par slot 5 dabata hai - inventory/GUI alag ho to alag item dabega.
- Sync **save nahi hota**: bot restart ke baad OFF, dobara `/sync on` karo.

**/sc kaise kaam karta hai:** configured player game chat me exactly `cmd` bheje (jaise `pull`) to bot turant block ki taraf muda, aur uske us face pe click karta hai jo bot ki taraf hai (`click_block`). `place` me block pehle hotbar me aata hai (inventory se move + select), phir (x y z) wale block ke us face pe lagta hai - yaani **x y z = jis block pe click/place hoga**, naya block uske bot-wale side pe aata hai. Click se pehle bot block ke center ki taraf mudta hai (rotation frame bhejke ~150ms ruka rehta hai, taaki server ko aim dikhe; pehle se aim me ho to wait nahi), aur click me eye position bhejta hai (bot.pos feet hai ya eye, khud pehchanta hai). Modern server pe aim `player_auth_input` se jata hai, 1.21.80 se purane pe legacy `move_player` se. Bot block se max 6 blocks door ho sakta hai, warna error aata hai. Click ke baad bot 0.9s tak server ka response sunta hai (`update_block` / `level_sound_event` block ke paas) aur Discord box me batata hai; kuch na aaye to warning aati hai. **Coords ke liye Java F3 ki "Targeted Block" line lo** (crosshair wala block) - "Block:" line tumhari apni position hai. `SC_DEBUG=1` se click ka exact packet console me print hota hai. Sender chat packet ke structured field se pehchana jata hai (`chat` -> source_name, `chat.type.text` -> parameters[0]). Jin servers pe chat ek formatted line aati hai (`MEMBER name [🍪 COOKIE]» message`) wahan line pehle `»` pe kati jaati hai: left = server ka prefix (rank + naam, `[tags]` aur colour codes hata kar), right = message; naam prefix ka aakhri hissa hona chahiye (rank = sirf pehla word). Message ke andar naam dhoondha nahi jata. Debug: `SC_DEBUG=1` se har chat event ka raw type/sender/message console me print hota hai. Doosre players, galat/inexact command, whisper, bot ke apne messages aur 2s ke andar duplicate events ignore hote hain. Result season channel me ek box me aata hai. Har sc apne season ke bot ka hota hai: sirf wahi bot us chat command par action chalata hai.

Season ke channel me jo bhi type karo wo usi bot se Minecraft me jata hai: `/cmd` = command, baaki sab chat. In-game chat wapas Discord channel me aata hai (chat bridge, dono taraf).

**Same-account safety:** ek Microsoft account = ek season. `/login` ya join ke time account (xuid) `sessions.json` me season se link hota hai. Wahi account doosre season me aaye to wo disconnect + uska login (`.auth_cache/<season>`) delete ho jata hai, pehla season touch nahi hota. Account badalna ho to pehle purana season `/removeseason` karo.

**Repeat messages:** retry/reconnect me same error baar-baar print nahi hota - log channel me ek hi baar aata hai (numbers badalne se farak nahi padta), join ho jane par ek line: "N repeat error messages hide kiye". Auto-reconnect ke dauran progress lines (plan/cycle) bhi hide rehti hain, sirf errors aur final result aate hain. Wahi error 30 min baad ya success ke baad dobara aaye to phir print hota hai.

**Logs:** `/setlogchannel` me har step emoji ke saath aata hai: 🧭 plan, 🔄 cycle, 📡/🌐 fail reason + 💡 fix hint + 🧾 raw error, 🔑 login link, ✅ login/join ok, 🔁 reconnect, ⛔ account conflict.

## Smart switch
1. `/join` pe HTTPS probe + UDP RakNet ping ek saath chalte hain.
   Server NetherNet announce kare -> NetherNet pehle. UDP ka answer na aaye -> RakNet ko chhota window (12s), phir NetherNet.
2. RakNet fail -> NetherNet, NetherNet fail -> RakNet = **1 cycle**. Total **3 cycles** (gap 3s, 6s). Phir error report.
3. Jo transport pehle server tak pahunch chuka tha wo agle cycle me pehle try hota hai; jo transport pichli baar chala wo yaad rakha jata hai.
4. NetherNet pe HTTP 400/404 = plain RakNet server -> NetherNet baaki cycles se hata diya jata hai.
5. Kick / ban / whitelist / Microsoft auth error pe switch nahi hota (switch se wo fix nahi hote).
6. Native RakNet silent par plain UDP zinda -> ek baar pure-JS RakNet backend.
7. Galat game version -> padosi versions automatic try.
8. **26.70 (protocol 2259)** jaise naye server: newest packet tables + server ka protocol number advertise hota hai.
9. Connected hone ke baad drop ho jaye to auto-reconnect (5s, 10s ... 60s, max 8 try); ban ho to ruk jata hai.

**Persistent disk nahi hai (Render Free)?** Season ka pehla login hone ke baad `/setlogchannel` wale channel me `MC_AUTH_CACHE_B64_<SEASON>.txt` file aati hai (console me bhi line print hoti hai). Uski value host ke env var me usi naam se daal do - agli boot pe login nahi maangega. Ye blob tera Microsoft token hai, private rakho. Disk pe tokens pehle se hon to env overwrite nahi karta.

`.auth_cache/` (Microsoft tokens + sessions.json) ko persistent disk pe rakho, warna redeploy pe dubara login karna padega. Restart ke baad online seasons khud rejoin karte hain.

## Slash commands register nahi ho rahe ("Missing Access")
Startup pe bot khud batata hai ki wo kin servers me hai aur kya galat hai. Aam wajah:
1. `DISCORD_GUILD_ID` galat hai (channel/user ID ya doosre server ki ID). Server icon pe right-click -> **Copy Server ID** (Developer Mode ON).
2. Bot us server me hai hi nahi, ya invite kisi **doosri application** ke Client ID se bana tha. Developer Portal -> isi bot ka OAuth2 -> URL Generator -> `bot` + `applications.commands` -> usi link se add karo.
3. `.env` me ID quotes/space ke saath ho (ab auto-clean hota hai).
Guild register fail ho to bot global registration par fallback karta hai (dikhne me ~1 ghanta).

## /guiclick - slot suggestions
- `action:inv` -> inventory ke asli items (`4 · Server Selector (hotbar)`).
- `action:gui` -> khule GUI ke **named** slots (type karke search). GUI band ho to last-seen GUI `(last seen)`.

## Boxes (embed) - GUI log, bot log, important messages
- **GUI log** (`/setguilog` channel): har GUI ek box me - title `GUI opened — bot1`, named slots `Slot **13**: Sell All`, `Window info` (Type • Window ID • Total slots), time. Band hone par `GUI closed — bot1`. `/guiclick` ke baad naya GUI aaye to `GUI after click — bot1`.
- **Bot log** (`/setlogchannel`): har line box me, bar ka rang level batata hai - 🔴 error, 🟡 warning/retry, 🟢 ok, 🔵 info.
- **Important messages** season channel me (aur log channel me) highlight box: 💀 death (dark red), 🔴 band/join fail/login fail/account conflict, 🟠 disconnect, 🔑 Microsoft login link (yellow), 🟢 connected / login ok / wapas zinda.
- In-game chat plain text rehti hai (chat bridge).

## BattlePie / DonutSMP: "Boar > Timed out!" / "disconnect boar"
Geyser ka anti-cheat Boar latency reply **nanoseconds** me padhta hai. Bot ab har reply `x1,000,000` karke bhejta hai (real client jaisa) - ye har season/bot pe lagta hai kyunki sab ek hi Bot class chalate hain. Band karna ho: `MC_LATENCY_SCALE=1`.

## /refresh Discord me nahi dikh raha
Console me `N commands live: /newseason ... /refresh` line dekho. Global registration (DISCORD_GUILD_ID khali ya galat) me dikhne me ~1 ghanta lag sakta hai - `DISCORD_GUILD_ID` set karo (instant). Phir Discord me Ctrl+R.
#   B B - m i n e c r a f t 
 
 #   B B - m i n e c r a f t 
 
 
## Proxies (hide your IP)

`/join` has an optional **proxy** choice. Each choice shows `location · address:port`
from `proxies.json` (Shadowsocks `ss://` links, max 25 show up in Discord).

With a proxy picked, everything that goes to the server — the HTTPS signalling,
the NetherNet probe and the game traffic (WebRTC/UDP) — leaves from the proxy's
IP. RakNet is skipped because it can't be proxied, so this works on **NetherNet
servers only** (e.g. BattlePie). If the proxy is down, the join fails; it never
falls back to a direct connection. The chosen proxy is saved with the season and
reused on restore.

Add or remove proxies by editing `proxies.json`:

```json
[{ "location": "Denmark", "link": "ss://BASE64(method:password)@host:port#Denmark" }]
```

Supported ciphers: `aes-128-gcm`, `aes-256-gcm`, `chacha20-ietf-poly1305`.
