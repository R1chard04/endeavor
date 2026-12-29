# Endeavor

A Minecraft bot that plays survival by itself, one stage at a time. The long-term goal is to beat the game (kill the Ender Dragon), which is where the name comes from: it's always working its way toward the End.

It uses [Mineflayer](https://github.com/PrismarineJS/mineflayer), so the bot joins the world as its own player, named **Endeavor**, separate from you. You can play alongside it and give it jobs in chat, or let it play on its own.

## Status

| Stage | What the bot can do | Status |
|---|---|---|
| 1. Wood | Find trees, chop the whole trunk, pick up the logs | ✅ |
| 2. Tools | Craft planks, sticks and a crafting table, then wooden and stone pickaxes | ✅ |
| 3. Survive | Fight or run from mobs (hit a creeper and back off before it blows up), eat, hunt and cook food (deep underground, it goes up to the surface first: animals and trees are no use looking for in a cave), sleep in a bed at night when it's safe (overworld only) or dig in, swim (float when the water's over its head, climb out onto the bank, steer against currents and hold its place in one), get out of lava, fire and water. When it dies and drops everything, it goes back for it | ✅ |
| 4. Iron | Mine iron (lighting tunnels with torches), smelt, make an iron pickaxe, sword, shield, armor and a water bucket; wear armor, fight behind the shield (raised between swings: it stops arrows, fireballs, most melee hits and creeper blasts), pour water on lava and fire, throw away junk when its inventory fills up (only where it won't pick it straight back up) | ✅ On its own, from stone tools to an iron pickaxe, shield, sword, water bucket and chestplate in about 10 minutes, at full health. The last three armor pieces use the same steps |
| 5. Diamonds | Find diamonds deep down (seeing ore up to 64 blocks away, digging toward it a few blocks at a time, never next to lava) and make a diamond pickaxe | ✅ Three diamonds from the surface in about 3 minutes, at full health |
| 6. Nether | Build a portal: make obsidian from lava (scoop it, pour it on dry floor, pour water next to it, mine it), dig gravel for flint, craft flint and steel, build the frame and light it. Go through and back (it remembers the portal at each end, even after a restart). Get along with the Nether's mobs: piglins leave it alone while it wears a piece of gold, zombified piglins are never hit (not even by a sword's sweep), endermen only once angry, hoglins and piglin brutes always; magma cubes it walks on past, and only hits back at one that's hitting it; it faces ghasts behind the shield and bats their fireballs back. Blaze rods: find a fortress and its spawner (digging its way up from below if need be), go to each blaze behind the shield (turning it to whichever is about to fire, or to a fireball on its way), and wall itself in to heal when badly hurt | Portal ✅ From no obsidian and no lava in sight to a lit portal 60 blocks down in about 8 minutes, at full health. Portal travel ✅. Nether mobs ✅ in live tests (piglins with and without gold, zombified piglins next to a fight, a hoglin, an angry enderman); a ghast ⚠️ about 2 times in 3 (its blasts set the netherrack alight, and the fire is what kills it). Blaze rods ⚠️ works, but against a crowd of blazes at an open spawner (and no fire resistance) it dies about half the time: in the latest runs, 7 rods at a spawner in 2 to 6 minutes, and 2 rods at a real fortress (placed with `/place structure`) climbing up from 40 blocks below it in 1½ to 7 minutes |
| 7. Ender pearls | Hunt endermen in a warped forest. It walks up to a calm one (never meeting its eyes) and puts a boat down just touching it: a boat picks up a mob right up against it (the server won't put one down on a mob, so it goes a hair to one side). Stuck in the boat, the enderman can't teleport or reach, and Endeavor hits it from just outside its reach (with no room to step back, it moves round to a better spot). One that's angry, or turns on it on the way, it fights behind the shield straight away, aiming low (never at its eyes, or it teleports away) | ✅ Calm endermen: 20 boats out of 21 caught one (the miss walked off as the boat landed; the next try got it), so every one it went for ended up in a boat, dead in about 5 seconds, never touched, boat taken back. Angry ones shove about too much to catch (3 boats in 9, taking hits all the while), so it doesn't try; behind the shield it won 8 fights out of 8 against one, and 3 out of 3 against two at once. 2 pearls among ten endermen in under 2 minutes |
| 8. Stronghold | Craft eyes of ender, throw one out in the open (up to the surface first if it's in a cave), pick it up again, walk 100 blocks to the side, and throw again: where the two lines cross is the stronghold. Dig down to the portal room from dry land, break the silverfish spawner, put its bed down and click it (so that dying in the End brings it back there), fill the frame and step through | ✅ From 200 blocks off to the End in about 4 minutes, with 14 eyes made and 2 thrown |
| 9. Dragon | Shoot the crystals with a bow (one to three arrows each), climb up to the two in cages, or to all of them without a bow, and hit them from behind a block; then fight the dragon each time it lands, from in the fountain right under it. Keep out of its breath and away from its head, go home through the portal it leaves, and stop there: that's the game beaten | ✅ In live tests in iron armor on Easy: ten crystals in 2 to 4 minutes, the dragon in 6 to 8. From the kit to the credits with `!auto` in 13 and 17 minutes, without dying. It can still die to a crowd of endermen |

## Setup

You need Node.js 22.9 or newer, Java 21, and Minecraft Java Edition **1.21.11** (pick it in the launcher under Installations). Mineflayer doesn't support 26.2 yet.

```bash
npm install
npm run server:setup     # downloads the official server from Mojang into ./server
```

The server won't start until you accept the [Minecraft EULA](https://aka.ms/MinecraftEULA) by setting `eula=true` in `server/eula.txt`. Then:

```bash
npm run server:start     # leave this running; type "stop" to shut it down
npm start                # in a second terminal: the bot joins and waits for chat commands
npm start -- --auto      # ...or the bot plays on its own
```

In Minecraft, go to Multiplayer → Direct Connection → `localhost` to join the same world.

The test server:
- only accepts connections from your computer (`server-ip=127.0.0.1`);
- runs in offline mode, so the bot doesn't need its own account (don't expose this server to the internet);
- starts on Peaceful, with spawn protection off so the bot can break blocks near spawn. Type `difficulty easy` in the server console when you want mobs. **The Nether stage needs Easy or harder**: on Peaceful there are no blazes or endermen, and spawners don't spawn.

## Playing on its own

With `npm start -- --auto` (or `!auto` in chat), the bot works through a list of goals in [src/brain/goals.js](src/brain/goals.js), most important first:

1. Go back for its things, if it died and dropped them. They last 5 minutes, but that clock only runs while the place is loaded (somebody within the server's simulation distance), so far off they keep, and it can sleep or eat first; once their time is running it goes, night or not. It doesn't go if it died in lava or fell into the void, if it can't get there within the 5 minutes, or after dying three times on the way. (With `gamerule keep_inventory true` it never drops anything. That's off in a new world.)
2. Get through the night (in the overworld only: the Nether and the End have no night, and beds explode there): sleep in its bed once no monster is near, or dig a sealed hole and wait for morning.
3. Find food when it's getting hungry.
4. Wooden pickaxe → stone pickaxe → stone sword → 5 steaks' worth of cooked food → a bed → plenty of food (20 steaks' worth, and more each time half of that is gone; deep underground only once it's down to 5) → torches → iron pickaxe → shield → iron sword → water bucket → iron chestplate, leggings, boots and helmet → diamond pickaxe → flint and steel → a Nether portal (with a spare bucket for making obsidian).
5. Ready the Nether trip: golden boots (piglins leave anyone wearing gold alone), a boat (to trap endermen in), a spare sword and shield unless the ones it has will last, 64 blocks (to wall itself in with when badly hurt) and at least 8 steaks' worth of food. Then through the portal: 7 blaze rods, 12 ender pearls, and back home (with two pearls to spare). In the Nether the overworld's goals wait until it's back, and if its sword and shield wear out, it goes home for more. Food it gets from hoglins: one that's nearby once half its food is gone, and below 5 steaks' worth it goes looking for them in a crimson forest, if there's one in sight or it remembers one that's nearer than home. It cooks the pork if it has coal and a furnace on it. No hoglins, and down to 3 steaks' worth: home for more.
6. The End: eyes of ender, a sword, a shield, 64 blocks and 8 steaks' worth of food, then find the stronghold, open its portal, destroy the crystals, kill the dragon, and go home. Then it stops and says so: `!auto` again if you want it to play on. At night, on the way, it hunts spiders for up to 5 minutes if it has no bow yet (3 string make one, and then it makes arrows); if it finds none, it does without. If it dies in the End it wakes up at its bed by the portal and goes back in. One eye in five breaks when thrown, so while it's in the Nether it gets enough for 14: 12 for the portal, and one for each throw. If it's still short of eyes at the portal, it goes back to the Nether for just as many pearls and rods as it needs.

If something more important comes up, such as nightfall or hunger, it sets the current goal aside and comes back to it later. A goal that fails waits a while before the bot tries it again. If the bot dies it respawns, goes back for its things, and carries on from what it has (without `!auto` it gets its things back too, and then waits for commands); if it gets disconnected it reconnects. `!status` tells you what it's working on (`get 3 more ender pearls`: how many it's still short, spares included; `find the stronghold`). The terminal (and `.endeavor/endeavor.log`) says more: where it's going and where it is, with coordinates, distance and direction (`On my way to the portal at (-96, 35, 13): I'm at (128, 41, 19), it's 225 blocks to the west, 6 down`), and in a fight with blazes what it's doing about which one (going for it, shield up, hiding, backing off). In chat it also says when a tool or a piece of armor wears out and breaks.

## Chat commands

| Command | What it does |
|---|---|
| `!auto [off]` | Play on its own (or stop) |
| `!status` | What it's working on, where it's on its way to (coordinates and how far), plus health, food and position |
| `!wood [n]` | Chop n logs of any kind (default 16) |
| `!get <item> [n]` | Get an item any way it can (mine, hunt, craft, smelt), e.g. `!get cooked beef 4` |
| `!plan <item> [n]` | Show the steps without doing them |
| `!give [item\|logs]` | Bring you everything, or one kind of item |
| `!come` | Come to you, level with you: it works out the whole way first, swims as far as it can and builds the rest (a step out of the water, a pillar up to you). If it's short of blocks it says how many it needs and mines dirt (or stone, with a pickaxe) first. If there's no way, it says so without moving. Under water, it comes to the surface above you |
| `!eat` | Eat something now |
| `!portal` | Build and light a Nether portal right here. It gets what's missing first: obsidian (made from lava, which needs a diamond pickaxe, a water bucket and a spare bucket) and flint and steel |
| `!nether` | Go through the Nether portal nearby. It remembers the portal at each end (in `.endeavor/state.json`), so it can find its way back even after a restart (a bed it had to leave somewhere is in there too). Each world has its own memory in there: in a new one it starts from the beginning |
| `!home` | Back to the overworld through the portal it came by (from the End: through the one the dead dragon leaves) |
| `!rods [n]` | Get blaze rods (default 7): find a fortress and its spawner, and fight the blazes there behind its shield. In the Nether only |
| `!pearls [n]` | Get ender pearls (default 12) from endermen: it heads for a warped forest, where they crowd, and traps them in a boat if it has one |
| `!stronghold` | Find the stronghold with eyes of ender (it takes two throws, which can be the same eye, and up to 12 for the portal), break the silverfish spawner, put its bed down there as its respawn point, and open the End portal |
| `!end` | Go to the End, through the portal it opened |
| `!crystals` | Destroy the End crystals: with a bow if it has one, else climbing up to each |
| `!dragon` | Destroy the crystals, then kill the ender dragon |
| `!sleep` | Sleep in its bed, or dig in for the night. It also goes to bed by itself at night when it's waiting for commands, has a bed and nothing hostile is within 12 blocks, so you can skip the night together. A command wakes it (it takes its bed along) |
| `!inv` | List what the bot is carrying |
| `!stop` | Stop the current job (and `!auto`), and stay up for the rest of the night |

You can also give the bot one job from the terminal:

```bash
npm start -- --wood 10
npm start -- --get stone_pickaxe --exit   # disconnect when done (handy for testing)
```

Settings such as the bot's name, the server address and who's allowed to give commands go in a `.env` file. See [.env.example](.env.example).

## How it works

The code is built in layers, so each new stage mostly means adding skills and goals:

1. **Skills** ([src/skills/](src/skills/)) are small actions: `collect` (find blocks, break them, pick up drops), `craft`, `hunt`, `smelt`, `combat` (blocking with the shield between swings, against any mob), `weapons` (what to fight with: the best sword or axe, else a pickaxe, and a spare shield when the first one breaks), `eat`, `night` (bed or shelter, and when it's night and safe), `equipment` (wearing the best armor), `buckets` (filling one, pouring it on lava or fire, and going back for water it had to leave), `throwing` (junk: it works out where a throw would land, since anything within a block and a half is back in its pockets two seconds later; in a shaft, where it would all drop at its feet, it keeps it, or once it's short of room digs a pocket two blocks into the wall and throws it in there; then it stays clear of it), `obsidian` (making it from lava at the edge of a pool, or mining natural obsidian off a lava lake: water on top first, so the lava under it turns to obsidian and catches the drop), `portal` (building and lighting one), `light` (torches underground), `explore`, `journey` (long walks), `hide` (getting out of sight of mobs that shoot), and helpers for stations (placing and picking up tables, furnaces and beds, carving a niche for them in tight tunnels), players and the inventory. [src/movement.js](src/movement.js) sets how the bot may move: it doesn't sprint (sprint-jumping, it hopped about and now and then fell), sneaks while it walks level beside a big drop or lava (so it can't step off its own bridges), drops up to 6 blocks only when there's no other way down and it has health to spare, never digs next to lava, builds with any dirt or common stone it carries, and has extra moves for water (swimming up, climbing out onto a bank, or placing a block as a step where the bank is too high). Swimming routes follow the surface, since the bot floats. Building costs more than swimming or walking further, since blocks run out, and routes can be planned without moving to count the blocks they take. Routes keep away from lava: a step beside it costs extra, coming down off a ledge next to it costs a lot, no corner is cut past it, and nothing is dug or built while standing on gravel that hangs over a drop or lava (the whole sheet comes down) or right beside lava flowing over the floor. [src/routes.js](src/routes.js) makes the pathfinder plan a whole route before the first step and then stick to it: on its own it sets off along half-made plans that change every tick, and that's how the bot used to walk and hop off edges. A walk that's called off halfway through a jump still lands where it was going (letting go of the keys there dropped it 8 blocks once, and into lava once). Planning a walk of hundreds of blocks whole takes too long, so [src/skills/journey.js](src/skills/journey.js) goes about 32 blocks at a time, whichever way is easiest, goes round when there's no way on (further to the side each time), and in the Nether stocks up on netherrack to bridge lava seas with (out of blocks in the middle of a bridge, it goes back for more).

   The End has [src/end/](src/end/): `stronghold` (an eye of ender flies straight toward the stronghold, so two throws from about 100 blocks apart cross right at it; then it digs down from dry land to the portal room, whose frame it sees through the walls), `crystals`, `breath` (keeping out of the dragon's purple clouds) and `dragon` (while it circles, the bot waits 26 blocks from the middle, where it comes for it less often than close by; once it's coming down to land it goes closer, and hits its body from in the fountain, or from the rim when it sits too high for that). [src/skills/bow.js](src/skills/bow.js) works out an arrow's flight against the blocks in its way: low crystals it shoots straight, and onto the tall pillars, whose edge hides the crystal from below, it drops the arrow from above. The two in cages it can't shoot, so it builds up beside the pillar and hits the crystal from just under the edge, with a block put down in between (from on top of a wide pillar, two blocks): the blast doesn't touch it. The dragon it fights when it lands, from its flank toward the tail: touching the head costs 10 health, and that's the way it breathes. If it falls a long way, anywhere but in the Nether, it pours its water bucket out under itself just before it lands ([src/skills/clutch.js](src/skills/clutch.js)). Walking with endermen about, it looks down a little, so as not to look them in the eyes.

   The Nether has its own folder, [src/nether/](src/nether/): `travel` (through portals and back), `scout` (long straight legs, scanning everything loaded around it for a fortress or a warped forest), `blaze` (rods at a fortress spawner), `hoglins` (food) and `pearls` (endermen, in a boat trap, or behind the shield; it looks for real forest floor, waits there a bit, and walks on to another part if none turn up). A spawner makes more blazes for as long as someone is within 16 blocks, so it gets its blocks before going near, and builds there only as a last resort. It stays by the spawner: a blaze more than 8 blocks from it is left to come closer, unless it's right beside the bot. A rod it picks up the moment it drops, in the middle of the fight, stopping only for a fireball about to land. It doesn't retreat from a crowd of them: that was tried, and while it wasn't killing them they piled up, up to 13. Beside a deep drop or lava it doesn't go to a mob, but steps back to firm ground and lets it come: one hit could knock it in. A blaze it can't get to (over a drop, too high up) it hides from instead of facing it for ever: they come closer, or lose interest. Who's a threat is in [src/skills/mobs.js](src/skills/mobs.js): piglins leave it alone while it wears gold (it puts golden boots on in the Nether), zombified piglins are never hit (a full-strength sword swing sweeps onto mobs next to the target and would turn the whole group, so near one it swings a little short of full strength), endermen only once angry (and it never looks one in the eyes up close, or it teleports away), and water is never poured in the Nether (it boils away). [src/skills/cover.js](src/skills/cover.js) walls the bot in (four sides two high, and a roof) to heal when it's badly hurt by blazes, which shoot at its back if it runs. Whatever is right at it, it drives off first: building takes 5 seconds with the shield down.

2. **Planner** ([src/planner/planner.js](src/planner/planner.js)) works backward from a goal item. Ask for steak and it works out: cows to hunt, a furnace (8 cobblestone, so a wooden pickaxe first), and fuel (coal if it has some, planks if not). It reads recipes from `minecraft-data`, picks the cheapest options given what's nearby, and if its first choice turns out to be a dead end it tries the next one.
3. **Executor** ([src/skills/obtain.js](src/skills/obtain.js)) does the first step of the plan, then asks for a new plan. If something unexpected happens (it chopped spruce instead of oak, a reflex interrupted it), the next plan accounts for it.
4. **Survival reflexes** ([src/survival/reflexes.js](src/survival/reflexes.js)) are checked twice a second, and straight away when in lava, when lava starts to flow its way or when a creeper starts hissing. They interrupt whatever is running to escape lava, get out of the dragon's breath, get out of the way of lava that's coming ([src/skills/lava.js](src/skills/lava.js) works out where it can flow to; in the Nether, springs start to flow when the bot first comes near), put out fire, swim up for air, shield from or get away from a creeper about to blow up, face a ghast behind the shield (and bat its fireballs back), run away (or, from blazes, wall itself in and heal; an enderman, which it can't outrun, it fights on behind the shield), fight back, eat, fetch water it poured out and had to leave, or throw away junk (stone it has no use for, cave clutter, what it dragged back from the Nether, and tools it has outgrown; while it's working, only once the inventory is all but full), and then the job resumes. In the background they also put on any better armor and a shield, and keep the bot afloat in water ([src/skills/swimming.js](src/skills/swimming.js)). Mobs it can't reach (deep under water, across a gap) are left alone for 30 seconds instead of chased in circles, and if one of those keeps hurting it, it moves away (from blazes, out of their sight). The [task runner](src/tasks.js) handles interrupting and resuming. **Bedtime** ([src/survival/bedtime.js](src/survival/bedtime.js)) puts the bot to bed at night while it waits for commands. [src/fixes.js](src/fixes.js) fixes problems in the libraries underneath: Minecraft's block data for 1.21.11, where ores and obsidian were missing their pickaxe speeds (obsidian took 75 seconds to dig with a diamond pickaxe instead of 9.4), the tool plugin, which retried for ever (until the bot ran out of memory) when no tool could mine a block, and the pathfinder: stopping it while the bot stood still left a stop pending that killed the next route the moment it started; pillaring up, it put the block down while the bot was still in its way (the server refused it, 185 times on one crossing); asked for a route in mid-air, it planned from a floor that wasn't there; stopped while leaning out over an edge to bridge, it moved the bot to the middle of the empty block next to it; and stuck on a step it couldn't make, it planned the same step again, for ever (now it goes another way for 3 minutes); and beside a drop, it left out the step down and tried to walk straight to the one after it, through the rock.
5. **Brain** ([src/brain/](src/brain/)) picks goals when the bot plays on its own.

[src/planner/sources.js](src/planner/sources.js) lists where raw items come from: blocks the bot may break (a whitelist, so it never tears down a house for planks), animals to hunt, and what to smelt. Extending it is part of each new stage.

## Tests

```bash
npm test
```

These run without a server: the planner (plans for many situations), the task runner (interrupting and resuming jobs), the brain (goal order, switching priorities, retrying), combat and the reflexes (which mobs are a threat, the shield, blazes, taking cover), the boat trap, and more, with fake bots.

### Live tests

Some things only show up in a real game: how blazes actually move, whether an enderman really sits down in the boat. [scripts/live/](scripts/live/) runs Endeavor through a scenario on a throwaway server (a copy made in a temp folder from `server/server.jar`; your `server/world` is never touched), with a second bot, `Tester`, setting things up from the console, watching and checking:

```bash
npm run test:live -- nether-blaze-spawner   # one scenario
npm run test:live -- --all                  # all of them
npm run test:live -- --stop                 # stop the test servers
```

Scenarios are JSON in [scripts/live/scenarios/](scripts/live/scenarios/): the steps (console commands, chat, waits, traces of position and health) and the checks that decide pass or fail. The Nether ones build an arena high above the lava sea (walled and roofed in glass) and give Endeavor iron armor, a sword and a shield: piglins with and without gold, zombified piglins next to a magma cube it fights, a baby zombified piglin that has turned on it, a hoglin, a ghast, an angry enderman, a blaze spawner, endermen to trap, a portal there and back, and a real fortress (placed with `/place structure`) to find in real Nether terrain. The `enderman-*` scenarios trap endermen in a boat (a calm one in the open, one up a step among warped stems and roots; an angry one it fights at once) and fight angry ones without a boat (one, then two at once). The `bridge-*` scenarios have it cross from one floating island to another over a void or a lava lake: on a diagonal, up, down, and all three at once (and one too far down, where it should say it can't get there, not jump), or setting off while leaning out over the edge; `step-down` has it walk down ledges. In `lava-coming` a lava spring opens next to it (in the open, then at the mouth of a dead end), and `lava-walk` takes it off a ledge and past pools. `nether-long-walk` has it walk home through 230 blocks of real Nether to a portal it only remembers. `teleport-while-digging` moves it to another dimension and then far off in the middle of a tunnel, and `bed-from-water` has night fall while it's swimming in a lake. In `gear-breaks` its sword and shield wear out in the middle of a fight, in `enderman-boat-pinned` it's right beside an enderman in a boat with a wall at its back, and in `spider-on-wall` a spider clings to the wall above it. `bed-left-behind` has zombies wake it. The `blaze-*` scenarios check that every hit is made with the sword, that it goes straight for the rod after a kill, and that it leaves the spawner once it has its rods. The `end-*` scenarios use a normal world with a real stronghold and the real End: `end-portal` starts 200 blocks from the stronghold with a dozen eyes of ender, `end-crystals-bow` and `end-crystals-climb` destroy the crystals with and without a bow, `end-dragon` fights the dragon, `end-clutch` falls 30 blocks onto its water bucket, and `end-auto` does all of stage 7 with `!auto`, from the kit to the credits. A dead dragon stays dead, so `end-crystals-bow`, `end-dragon` and `end-auto` each need a fresh world: stop the server and delete the `world` folder in its temp folder. To run several at once, give each its own server: `ENDEAVOR_LIVE_COPY=1` (2, 3...) in front of the command, and of `--stop`. A command the server doesn't understand fails the run. You need `eula=true` in `server/eula.txt` first.

## Known weak spots

- **Lava**: standing in a pool of still lava, it pours its water bucket at its feet (the lava around turns to stone). Walled in, in a hole with lava pouring in, it climbs straight out instead, putting blocks under itself if it has some: pouring water there doesn't stop the lava. A hole three blocks deep is still about even odds (lava lifts you slowly, and costs about 5 health a second). In the Nether it moves out of the way of lava flowing toward it, but a brush with lava still burns for 15 seconds, about 15 health, and nothing puts that out there. It makes obsidian only well away from lava, since the water it pours pushes it back. **Fire** on the ground: it pours its water bucket, or without one steps out of the flames (into water if there's some within 16 blocks). It never breaks blocks next to lava.
- **A Nether portal flooded by lava** (the game sometimes puts the far end in a cave with a spring in it): it stays inside the portal, unhurt, but can't get back home either, since a portal only works again once you've stepped out of it. It doesn't wall the lava off to make room yet.
- **Water with a ceiling** (a flooded cave, an underwater tunnel) can still drown it: it floats up, but if there's rock above it has nowhere to breathe. Climbing up from deep down, it goes round water in the rock, so as not to let it in.
- **Underground water** once drowned it mid-fight. It now skips ore that touches water, surfaces earlier and won't fight while short of air; it hasn't drowned since, but flooded caves are still the riskiest place it goes.
- **Swords and shields wear out**: 7 rods and 10 pearls used up an iron sword and a shield. It makes a spare of each before the trip, and with both gone it goes home for new ones (for the last pearls, a boat will do). Without a shield it leaves calm endermen alone unless it gets them in a boat.
- **Skeletons** are much less of a threat with a shield and armor (it won at full health in testing), but without them they can still win.
- **Interrupted jobs can leave a furnace or crafting table behind.** If the bot gets pulled away (by a fight, say) and wanders off, it builds a new one later instead of going back for it.
- **Dying loses everything.** It doesn't go back to pick up its items yet. In the Nether that's worse: it wakes up at home with nothing.
- **Finding a fortress** is a straight-line search (long legs, turning when blocked), so in rough terrain it can take a while, and it stops after 3000 blocks.
- **Ghasts** it only faces behind the shield and bats their fireballs back (and walls itself in once hurt); it doesn't try to kill them. On netherrack their blasts start fires that never go out, and with no water in the Nether, a long ghast fight still kills it about one time in three.
- **Wide lava seas** take it a long time: every step across costs a block, and when it runs out it walks back for more. A 425-block trip across one didn't finish in 8 minutes (it stayed alive). Between a portal and a fortress 280 blocks apart over land it takes 3 to 4 minutes.
- **Pearls in a real warped forest** come slowly: one every minute or two at best (11 in 14 minutes in a real game), and about one in five minutes in testing, with a fortress next door whose blazes and magma cubes kept interrupting. The ground is bumpy, so there's often no room for the boat, and then it fights behind the shield instead.
- **Blaze spawners** are the most dangerous place it goes. It goes to each blaze behind its shield and walls itself in to heal, but a crowd of them (a spawner makes up to four at a time, and they shoot from 20 blocks off) still kills it about half the time: blazes appear in the gaps of its wall before it's finished, the fire keeps burning after it's in, and after five or six covers it's out of blocks. What players do, and what's next for it: a fixed shelter by the spawner with a slot too low for a blaze to fit through, or fire resistance potions (piglins barter them for gold).

- **The End's endermen**: it takes care not to look at them, but the island is full of them, and it still ends up in a fight every minute or so, often just as the dragon lands.

## Troubleshooting

- **`client timed out after 30000 milliseconds`**: the bot heard nothing from the server for 30 seconds. On a laptop this usually means the computer went to sleep, which freezes both the server and the bot. A MacBook on battery sleeps when the lid is closed, even if apps ask it to stay awake. Keep the lid open (or plug in an external display) while the bot works. With `--auto`, the bot reconnects on its own.
- **What was it doing?** Everything it logs is also saved to `.endeavor/endeavor.log` (the one before that to `endeavor.log.1`). Paste the part around a problem when you report it.
- **`ECONNREFUSED`**: the server isn't running. Start it with `npm run server:start`.
- **The bot ignores your commands**: if `BOT_OWNER` is set in `.env`, it only listens to that player.
- **Want a fresh world?** Stop the server and delete `server/world`. The next start generates a new one.

## Testing a later stage

Don't play from scratch every time. On the server console (or in game as an op), set up the situation you want to test:

```
op YourName
difficulty easy
give Endeavor minecraft:stone_pickaxe
give Endeavor minecraft:white_bed
time set 13000
execute at Endeavor run summon minecraft:zombie ~5 ~ ~
```

### Testing the Nether

The Nether needs **Easy or harder** (`difficulty easy`): on Peaceful there are no blazes or endermen. A one-command kit gives Endeavor everything it would have got for itself by then, so `!auto` goes straight to the portal:

1. Install the data pack once: `npm run datapack`, then type `reload` in the server console.
2. Build a portal, or have Endeavor build one (`!portal` needs obsidian or a way to make it).
3. In the console: `function endeavor:nether_kit` (in game: `/function endeavor:nether_kit`). That's iron armor and a shield, golden boots to wear in the Nether, an iron sword, a spare sword and shield, a diamond pickaxe, flint and steel, a water bucket, a bed, torches, a boat, 64 cobblestone and 32 steak. It takes nothing away, so blaze rods and pearls it already has stay.
4. `!auto`. It goes through the portal, gets 7 blaze rods and then 12 ender pearls, and comes home.

To have it keep trying when it dies:

- `gamerule keep_inventory true` (for you as well): it respawns with everything, and `!auto` carries on by itself. It walks back to the portal it remembers (or `tp Endeavor <x> <y> <z>` it there). It also remembers where it found the blaze spawner and the warped forest, and goes back to them.
- Without it, it goes back through the portal for what it dropped. If that's lost (in lava, say): `function endeavor:nether_kit` again (and `tp` it to the portal).

Finding a fortress is the least tested part, so to test the fighting, put one near the portal. In the Nether, standing about 100 blocks from the portal: `/place structure minecraft:fortress`. `/locate structure minecraft:fortress` tells you how far off the nearest natural one is. You can also test one job at a time: `!nether`, `!rods 2`, `!pearls 2`, `!home`.

### Testing the End

1. Install the data pack (`npm run datapack`, then `reload` in the server console).
2. `function endeavor:end_kit`. That's what it has by then: iron armor and a shield, swords, a diamond pickaxe, a bow and 32 arrows, 7 blaze rods and 14 ender pearls, a water bucket, a bed, blocks and food.
3. `!auto`. It makes the eyes of ender and sets off. The stronghold is 1300 to 2800 blocks from the middle of the world, so to skip most of the walk, ask `/locate structure minecraft:stronghold` and `tp Endeavor` to the ground a few hundred blocks from it.

Or one job at a time: `!stronghold`, `!end`, `!crystals`, `!dragon`. With `gamerule keep_inventory true` it still has everything when it dies there, and goes back in.
