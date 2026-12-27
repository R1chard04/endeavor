# Everything Endeavor has by the time it sets off for the End (stages 1-7), so
# with !auto on it goes looking for the stronghold right away. Run it after
# Endeavor joins:   /function endeavor:end_kit
# It doesn't take anything away.

item replace entity Endeavor armor.head with minecraft:iron_helmet
item replace entity Endeavor armor.chest with minecraft:iron_chestplate
item replace entity Endeavor armor.legs with minecraft:iron_leggings
item replace entity Endeavor armor.feet with minecraft:iron_boots
item replace entity Endeavor weapon.offhand with minecraft:shield

give Endeavor minecraft:iron_sword
give Endeavor minecraft:iron_sword
give Endeavor minecraft:shield
give Endeavor minecraft:diamond_pickaxe
give Endeavor minecraft:flint_and_steel
give Endeavor minecraft:water_bucket

# What the eyes of ender are made of (two for throwing, twelve for the portal).
give Endeavor minecraft:blaze_rod 7
give Endeavor minecraft:ender_pearl 14

# For the crystals. Without a bow it climbs up to each of them instead.
give Endeavor minecraft:bow
give Endeavor minecraft:arrow 32

# A bed (its respawn point, by the portal), torches, blocks and food.
give Endeavor minecraft:red_bed
give Endeavor minecraft:torch 16
give Endeavor minecraft:cobblestone 64
give Endeavor minecraft:cooked_beef 32

effect give Endeavor minecraft:instant_health 1 5 true
effect give Endeavor minecraft:saturation 1 10 true
tellraw @a {"text":"Endeavor has its End kit","color":"gold"}
