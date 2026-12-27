# Everything Endeavor gets for itself before its Nether trip (stages 1-6),
# so with !auto on it goes straight to the portal. Run it after Endeavor
# respawns:   /function endeavor:nether_kit
# It doesn't take anything away (any blaze rods or pearls it has stay).

# Iron armor and a shield, and golden boots to carry: it puts those on in
# the Nether (piglins leave anyone wearing gold alone), iron back in the overworld.
item replace entity Endeavor armor.head with minecraft:iron_helmet
item replace entity Endeavor armor.chest with minecraft:iron_chestplate
item replace entity Endeavor armor.legs with minecraft:iron_leggings
item replace entity Endeavor armor.feet with minecraft:iron_boots
item replace entity Endeavor weapon.offhand with minecraft:shield
give Endeavor minecraft:golden_boots

# Tools (a diamond pickaxe counts for every pickaxe goal before it).
# A spare sword and shield too: the first ones wear out on the trip.
give Endeavor minecraft:iron_sword
give Endeavor minecraft:iron_sword
give Endeavor minecraft:shield
give Endeavor minecraft:diamond_pickaxe
give Endeavor minecraft:flint_and_steel
give Endeavor minecraft:water_bucket

# The rest of its kit: a bed, torches, a boat (to trap endermen in), blocks
# (to wall itself in with when it's hurt) and food.
give Endeavor minecraft:red_bed
give Endeavor minecraft:torch 16
give Endeavor minecraft:oak_boat
give Endeavor minecraft:cobblestone 64
give Endeavor minecraft:cooked_beef 32

# Full health and a full stomach.
effect give Endeavor minecraft:instant_health 1 5 true
effect give Endeavor minecraft:saturation 1 10 true
tellraw @a {"text":"Endeavor has its Nether kit","color":"gold"}
