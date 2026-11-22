# Endeavor

A Minecraft bot that plays survival by itself, one stage at a time. The long-term goal is to beat the game (kill the Ender Dragon), which is where the name comes from: it's always working its way toward the End.

It uses [Mineflayer](https://github.com/PrismarineJS/mineflayer), so the bot joins the world as its own player, named **Endeavor**, separate from you. You can play alongside it and give it jobs in chat, or let it play on its own.

## Status

| Stage | What the bot can do | Status |
|---|---|---|
| 1. Wood | Find trees, chop the whole trunk, pick up the logs | ✅ |
| 2. Tools | Craft planks, sticks and a crafting table, then wooden and stone pickaxes | ✅ |
| 3. Survive | Fight or run from mobs (hit a creeper and back off before it blows up), eat, hunt and cook food, sleep in a bed at night when it's safe (overworld only) or dig in, swim (float when the water's over its head, climb out onto the bank, steer against currents and hold its place in one), get out of lava, fire and water | ✅ |
| 4. Iron | Mine iron (lighting tunnels with torches), smelt, make an iron pickaxe, sword, shield, armor and a water bucket; wear armor, fight behind the shield (raised between swings: it stops arrows, fireballs, most melee hits and creeper blasts), pour water on lava and fire, throw away junk when its inventory fills up | ✅ On its own, from stone tools to an iron pickaxe, shield, sword, water bucket and chestplate in about 10 minutes, at full health. The last three armor pieces use the same steps |
| 5. Diamonds | Find diamonds deep down (seeing ore up to 64 blocks away, digging toward it a few blocks at a time, never next to lava) and make a diamond pickaxe | ✅ Three diamonds from the surface in about 3 minutes, at full health |
| 6. Nether | Build a portal: make obsidian from lava (scoop it, pour it on dry floor, pour water next to it, mine it), dig gravel for flint, craft flint and steel, build the frame and light it. Then find a fortress, get blaze rods | Portal ✅ From no obsidian and no lava in sight to a lit portal 60 blocks down in about 8 minutes, at full health. Fortress and blaze rods — |
| 7. Ender pearls | Trade with piglins or hunt endermen | — |
| 8. Stronghold | Craft eyes of ender, triangulate, find the portal | — |
| 9. Dragon | Destroy the crystals, fight the dragon | — |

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
- starts on Peaceful, with spawn protection off so the bot can break blocks near spawn. Type `difficulty easy` in the server console when you want mobs.

## Playing on its own

With `npm start -- --auto` (or `!auto` in chat), the bot works through a list of goals in [src/brain/goals.js](src/brain/goals.js), most important first:

1. Get through the night (in the overworld only: the Nether and the End have no night, and beds explode there): sleep in its bed once no monster is near, or dig a sealed hole and wait for morning.
2. Find food when it's getting hungry.
3. Wooden pickaxe → stone pickaxe → stone sword → a stock of cooked food → a bed → torches → iron pickaxe → shield → iron sword → water bucket → iron chestplate, leggings, boots and helmet → diamond pickaxe → flint and steel → a Nether portal (with a spare bucket for making obsidian).

If something more important comes up, such as nightfall or hunger, it sets the current goal aside and comes back to it later. A goal that fails waits a while before the bot tries it again. If the bot dies it respawns and starts over from what it has; if it gets disconnected it reconnects. `!status` tells you what it's working on.

## Chat commands

| Command | What it does |
|---|---|
| `!auto [off]` | Play on its own (or stop) |
| `!status` | What it's working on, plus health, food and position |
| `!wood [n]` | Chop n logs of any kind (default 16) |
| `!get <item> [n]` | Get an item any way it can (mine, hunt, craft, smelt), e.g. `!get cooked beef 4` |
| `!plan <item> [n]` | Show the steps without doing them |
| `!give [item\|logs]` | Bring you everything, or one kind of item |
| `!come` | Come to you, level with you: it works out the whole way first, swims as far as it can and builds the rest (a step out of the water, a pillar up to you). If it's short of blocks it says how many it needs and mines dirt (or stone, with a pickaxe) first. If there's no way, it says so without moving. Under water, it comes to the surface above you |
| `!eat` | Eat something now |
| `!portal` | Build and light a Nether portal right here. It gets what's missing first: obsidian (made from lava, which needs a diamond pickaxe, a water bucket and a spare bucket) and flint and steel |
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

1. **Skills** ([src/skills/](src/skills/)) are small actions: `collect` (find blocks, break them, pick up drops), `craft`, `hunt`, `smelt`, `combat` (blocking with the shield between swings, against any mob), `eat`, `night` (bed or shelter, and when it's night and safe), `equipment` (wearing the best armor), `buckets` (filling one, pouring it on lava or fire), `obsidian` (making it from lava at the edge of a pool, or mining natural obsidian off a lava lake: water on top first, so the lava under it turns to obsidian and catches the drop), `portal` (building and lighting one), `light` (torches underground), `explore`, and helpers for stations (placing and picking up tables, furnaces and beds, carving a niche for them in tight tunnels), players and the inventory. [src/movement.js](src/movement.js) sets how the bot may move: it never digs next to lava, builds with any dirt or common stone it carries, and has extra moves for water (swimming up, climbing out onto a bank, or placing a block as a step where the bank is too high). Swimming routes follow the surface, since the bot floats. Building costs more than swimming or walking further, since blocks run out, and routes can be planned without moving to count the blocks they take.
2. **Planner** ([src/planner/planner.js](src/planner/planner.js)) works backward from a goal item. Ask for steak and it works out: cows to hunt, a furnace (8 cobblestone, so a wooden pickaxe first), and fuel (coal if it has some, planks if not). It reads recipes from `minecraft-data`, picks the cheapest options given what's nearby, and if its first choice turns out to be a dead end it tries the next one.
3. **Executor** ([src/skills/obtain.js](src/skills/obtain.js)) does the first step of the plan, then asks for a new plan. If something unexpected happens (it chopped spruce instead of oak, a reflex interrupted it), the next plan accounts for it.
4. **Survival reflexes** ([src/survival/reflexes.js](src/survival/reflexes.js)) are checked twice a second, and straight away when in lava or when a creeper starts hissing. They interrupt whatever is running to escape lava, put out fire, swim up for air, shield from or get away from a creeper about to blow up, run away, fight back, eat or throw away junk (stone it has no use for, cave clutter, and tools it has outgrown), and then the job resumes. In the background they also put on any better armor and a shield, and keep the bot afloat in water ([src/skills/swimming.js](src/skills/swimming.js)). Mobs it can't reach (deep under water, across a gap) are left alone for 30 seconds instead of chased in circles, and if one of those keeps hurting it, it moves away. The [task runner](src/tasks.js) handles interrupting and resuming. **Bedtime** ([src/survival/bedtime.js](src/survival/bedtime.js)) puts the bot to bed at night while it waits for commands. [src/fixes.js](src/fixes.js) fixes problems in the libraries underneath: Minecraft's block data for 1.21.11, where ores and obsidian were missing their pickaxe speeds (obsidian took 75 seconds to dig with a diamond pickaxe instead of 9.4), and the tool plugin, which retried for ever (until the bot ran out of memory) when no tool could mine a block.
5. **Brain** ([src/brain/](src/brain/)) picks goals when the bot plays on its own.

[src/planner/sources.js](src/planner/sources.js) lists where raw items come from: blocks the bot may break (a whitelist, so it never tears down a house for planks), animals to hunt, and what to smelt. Extending it is part of each new stage.

## Tests

```bash
npm test
```

These run without a server: the planner (plans for many situations), the task runner (interrupting and resuming jobs), and the brain (goal order, switching priorities, retrying).

## Known weak spots

- **Lava**: standing in a pool of still lava, it pours its water bucket at its feet (the lava around turns to stone). Walled in, in a hole with lava pouring in, it climbs straight out instead, putting blocks under itself if it has some: pouring water there doesn't stop the lava. A hole three blocks deep is still about even odds (lava lifts you slowly, and costs about 5 health a second). It makes obsidian only well away from lava, since the water it pours pushes it back. **Fire** on the ground: it pours its water bucket, or without one steps out of the flames (into water if there's some within 16 blocks). It never breaks blocks next to lava.
- **Water with a ceiling** (a flooded cave, an underwater tunnel) can still drown it: it floats up, but if there's rock above it has nowhere to breathe.
- **Underground water** once drowned it mid-fight. It now skips ore that touches water, surfaces earlier and won't fight while short of air; it hasn't drowned since, but flooded caves are still the riskiest place it goes.
- **Skeletons** are much less of a threat with a shield and armor (it won at full health in testing), but without them they can still win.
- **Interrupted jobs can leave a furnace or crafting table behind.** If the bot gets pulled away (by a fight, say) and wanders off, it builds a new one later instead of going back for it.
- **Dying loses everything.** It doesn't go back to pick up its items yet.

## Troubleshooting

- **`client timed out after 30000 milliseconds`**: the bot heard nothing from the server for 30 seconds. On a laptop this usually means the computer went to sleep, which freezes both the server and the bot. A MacBook on battery sleeps when the lid is closed, even if apps ask it to stay awake. Keep the lid open (or plug in an external display) while the bot works. With `--auto`, the bot reconnects on its own.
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
