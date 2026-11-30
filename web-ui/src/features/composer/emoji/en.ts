/**
 * Emoji dataset (lazy chunk): native Unicode only, nothing newer than Unicode 12 so that old phones do not show tofu, no skin tones.
 * One line per emoji: `<emoji> <keywords...>`. The ru/uk tables use the same emoji (compared without U+FE0F) with keywords in their language.
 */
export const GROUP_IDS = ['smileys', 'people', 'animals', 'food', 'activities', 'travel', 'objects', 'symbols', 'flags'] as const;
export type GroupId = (typeof GROUP_IDS)[number];

export const EN: Record<GroupId, string> = {
  smileys: `
😀 grinning smile happy
😃 smiley happy joy
😄 smile happy laugh
😁 grin beaming teeth
😆 laughing squint haha
😅 sweat smile nervous relief
🤣 rofl rolling laughing lol
😂 joy tears laugh lol
🙂 slightly smiling smile
🙃 upside down silly
😉 wink
😊 blush smile happy shy
😇 angel innocent halo
🥰 love hearts adore in love
😍 heart eyes love crush
🤩 star struck wow excited
😘 kiss blow love
😗 kissing
☺️ smiling relaxed happy
😚 kissing closed eyes
😙 kissing smiling eyes
😋 yum delicious tasty tongue
😛 tongue playful
😜 wink tongue crazy joke
🤪 zany crazy wild goofy
😝 squinting tongue silly
🤑 money mouth rich dollar
🤗 hug hugging warm
🤭 giggle oops hand over mouth
🤫 shush quiet secret silence
🤔 thinking hmm think
🤐 zipper mouth secret silent
🤨 raised eyebrow skeptical suspicious
😐 neutral face expressionless
😑 expressionless blank
😶 no mouth speechless silent
😏 smirk sly
😒 unamused bored annoyed
🙄 eye roll whatever
😬 grimace awkward
🤥 lying liar pinocchio
😌 relieved calm peaceful
😔 pensive sad thoughtful
😪 sleepy tired
🤤 drooling hungry
😴 sleeping zzz sleep tired
😷 mask sick ill medical
🤒 thermometer fever sick ill
🤕 bandage hurt injured head
🤢 nauseated sick green vomit
🤮 vomiting throw up sick
🤧 sneezing sneeze cold tissue
🥵 hot overheated sweating
🥶 cold freezing frozen
🥴 woozy drunk dizzy
😵 dizzy knocked out
🤯 exploding head mind blown shocked
🤠 cowboy hat
🥳 party celebrate birthday
😎 cool sunglasses
🤓 nerd glasses geek
🧐 monocle curious inspect
😕 confused puzzled
😟 worried anxious
🙁 slightly frowning sad
☹️ frowning sad
😮 open mouth surprised wow
😯 hushed surprised
😲 astonished shocked amazed
😳 flushed embarrassed blushing
🥺 pleading puppy eyes please
😦 frowning open mouth
😧 anguished
😨 fearful scared afraid
😰 anxious sweat cold sweat
😥 sad relieved disappointed
😢 crying tear sad
😭 sobbing crying loudly sad
😱 scream fear scared horror
😖 confounded frustrated
😣 persevering struggling
😞 disappointed sad
😓 downcast sweat sad
😩 weary tired fed up
😫 tired exhausted
🥱 yawning bored sleepy
😤 triumph steam angry huffing
😡 pouting angry red mad rage
😠 angry mad
🤬 cursing swearing symbols angry
😈 smiling devil horns evil
👿 angry devil imp
💀 skull dead death
☠️ skull crossbones danger death
💩 poop pile of poo
🤡 clown
👹 ogre monster
👻 ghost halloween boo
👽 alien ufo
👾 alien monster game video game
🤖 robot bot
😺 cat smile happy
😸 cat grin
😹 cat tears of joy laugh
😻 cat heart eyes love
😼 cat smirk wry
😽 cat kiss
🙀 cat weary scream shocked
😿 cat crying sad
😾 cat pouting angry
🙈 see no evil monkey
🙉 hear no evil monkey
🙊 speak no evil monkey
`,
  people: `
👋 wave hello hi bye hand
🤚 raised back of hand stop
🖐️ hand fingers splayed five
✋ raised hand stop high five
🖖 vulcan salute spock
👌 ok hand perfect
🤏 pinching small tiny
✌️ victory peace two
🤞 crossed fingers luck hope
🤟 love you gesture
🤘 rock on horns metal
🤙 call me shaka hang loose
👈 point left
👉 point right
👆 point up
🖕 middle finger rude
👇 point down
☝️ index up one
👍 thumbs up like good yes ok
👎 thumbs down dislike bad no
✊ fist raised power
👊 punch fist bump
🤛 left fist bump
🤜 right fist bump
👏 clap applause bravo
🙌 raising hands hooray celebrate
👐 open hands
🤲 palms up together
🤝 handshake deal agreement
🙏 pray please thanks folded hands
✍️ writing hand write
💅 nail polish manicure
🤳 selfie phone
💪 muscle strong biceps flex
🦾 mechanical arm robot
🦵 leg kick
🦶 foot
👂 ear listen hear
👃 nose smell
🧠 brain smart mind
🦷 tooth dentist
👀 eyes look see watching
👁️ eye
👅 tongue taste lick
👄 mouth lips
👶 baby child
🧒 child kid
👦 boy
👧 girl
🧑 person adult
👨 man
👩 woman
🧓 older person senior
👴 old man grandfather
👵 old woman grandmother
🙍 frowning person
🙎 pouting person
🙅 no gesture forbidden
🙆 ok gesture
💁 information person
🙋 raising hand question
🧏 deaf person
🙇 bow sorry respect
🤦 facepalm disbelief
🤷 shrug dont know
👮 police officer cop
🕵️ detective spy
💂 guard
👷 construction worker builder
🤴 prince
👸 princess queen
👰 bride wedding
🤵 groom tuxedo
🎅 santa claus christmas
🤶 mrs claus
🧙 mage wizard magic
🧚 fairy
🧛 vampire
🧜 merperson mermaid
🧝 elf
🧞 genie
🧟 zombie
💆 massage spa
💇 haircut
🚶 walking pedestrian
🏃 running runner
💃 dancer dance woman
🕺 man dancing dance
👯 bunny ears dance party
🧘 yoga lotus meditation
👪 family
👫 couple man woman
💏 kiss couple
💑 couple with heart
🗣️ speaking head talking
👤 silhouette bust user
`,
  animals: `
🐶 dog puppy pet
🐱 cat kitten pet
🐭 mouse
🐹 hamster
🐰 rabbit bunny
🦊 fox
🐻 bear
🐼 panda
🐨 koala
🐯 tiger
🦁 lion
🐮 cow
🐷 pig
🐽 pig nose
🐸 frog
🐵 monkey face
🐒 monkey
🦍 gorilla
🐔 chicken hen
🐧 penguin
🐦 bird
🐤 baby chick
🦆 duck
🦅 eagle
🦉 owl
🦇 bat
🐺 wolf
🐗 boar
🐴 horse
🦄 unicorn
🐝 bee honeybee
🐛 bug caterpillar
🦋 butterfly
🐌 snail slow
🐞 ladybug beetle
🐜 ant
🦟 mosquito
🦗 cricket grasshopper
🕷️ spider
🕸️ spider web
🦂 scorpion
🐢 turtle slow
🐍 snake
🦎 lizard
🦖 t-rex dinosaur
🦕 sauropod dinosaur
🐙 octopus
🦑 squid
🦐 shrimp
🦀 crab
🐡 blowfish pufferfish
🐠 tropical fish
🐟 fish
🐬 dolphin
🐳 whale spouting
🐋 whale
🦈 shark
🐊 crocodile alligator
🐅 tiger
🐆 leopard
🦓 zebra
🐘 elephant
🦏 rhino
🐪 camel desert
🦒 giraffe
🦘 kangaroo
🐃 water buffalo
🐂 ox bull
🐄 cow
🐎 horse racing
🐖 pig
🐏 ram sheep
🐑 sheep lamb
🦙 llama alpaca
🐐 goat
🦌 deer
🐕 dog
🐩 poodle dog
🐈 cat
🐓 rooster
🦃 turkey
🦚 peacock
🦜 parrot
🦢 swan
🕊️ dove peace
🐇 rabbit
🦝 raccoon
🦡 badger
🐁 mouse
🐀 rat
🐿️ chipmunk squirrel
🦔 hedgehog
🐾 paw prints
🐉 dragon
🌵 cactus desert
🎄 christmas tree
🌲 evergreen tree
🌳 tree deciduous
🌴 palm tree tropical
🌱 seedling sprout plant
🌿 herb leaf plant
☘️ shamrock clover
🍀 four leaf clover luck
🎍 bamboo
🍃 leaf fluttering wind
🍂 fallen leaf autumn
🍁 maple leaf autumn
🍄 mushroom
🌾 rice sheaf grain
💐 bouquet flowers
🌷 tulip flower
🌹 rose flower love
🥀 wilted flower sad
🌺 hibiscus flower
🌸 cherry blossom spring
🌼 blossom flower daisy
🌻 sunflower
🌞 sun with face
🌝 full moon face
🌚 new moon face
🌙 crescent moon night
⭐ star
🌟 glowing star shine
✨ sparkles shine magic new
⚡ lightning bolt electric
🔥 fire hot flame lit
💥 collision boom bang
🌈 rainbow
☀️ sun sunny weather
⛅ sun behind cloud
☁️ cloud
🌧️ rain cloud weather
⛈️ thunderstorm storm
❄️ snowflake snow cold winter
☃️ snowman winter
💧 droplet water
🌊 wave water ocean sea
🌍 earth globe europe africa
🌎 earth globe americas
🌏 earth globe asia
🪐 ringed planet saturn
`,
  food: `
🍏 green apple
🍎 red apple fruit
🍐 pear
🍊 orange tangerine
🍋 lemon
🍌 banana
🍉 watermelon
🍇 grapes
🍓 strawberry
🍈 melon
🍒 cherries
🍑 peach
🥭 mango
🍍 pineapple
🥥 coconut
🥝 kiwi
🍅 tomato
🍆 eggplant aubergine
🥑 avocado
🥦 broccoli
🥒 cucumber
🌶️ hot pepper chili spicy
🌽 corn
🥕 carrot
🥔 potato
🍠 sweet potato
🥐 croissant
🍞 bread
🥖 baguette french bread
🥨 pretzel
🧀 cheese
🥚 egg
🍳 cooking fried egg breakfast
🥞 pancakes
🥓 bacon
🥩 steak meat
🍗 chicken leg poultry
🍖 meat on bone
🌭 hot dog
🍔 hamburger burger
🍟 french fries chips
🍕 pizza
🥪 sandwich
🌮 taco
🌯 burrito wrap
🥗 salad green
🍝 spaghetti pasta
🍜 noodles ramen steaming bowl
🍲 pot of food stew
🍛 curry rice
🍣 sushi
🍱 bento box
🥟 dumpling
🍤 fried shrimp
🍙 rice ball
🍚 cooked rice
🍘 rice cracker
🍥 fish cake
🥠 fortune cookie
🍢 oden
🍡 dango
🍧 shaved ice
🍨 ice cream
🍦 soft ice cream
🥧 pie
🧁 cupcake
🍰 cake shortcake
🎂 birthday cake
🍮 custard pudding
🍭 lollipop candy
🍬 candy sweet
🍫 chocolate bar
🍿 popcorn
🍩 doughnut donut
🍪 cookie
🌰 chestnut
🥜 peanuts
🍯 honey pot
🥛 milk glass
🍼 baby bottle
☕ coffee tea hot beverage
🍵 tea matcha
🧃 juice box
🥤 cup with straw soda
🍶 sake
🍺 beer mug
🍻 beers cheers clinking
🥂 clinking glasses champagne cheers
🍷 wine glass
🥃 whiskey tumbler glass
🍸 cocktail martini
🍹 tropical drink
🍾 champagne bottle bubbly
🥄 spoon
🍴 fork and knife cutlery
🍽️ plate cutlery dinner
🥢 chopsticks
🧂 salt
`,
  activities: `
⚽ soccer football ball
🏀 basketball
🏈 american football
⚾ baseball
🥎 softball
🎾 tennis
🏐 volleyball
🏉 rugby
🎱 pool 8 ball billiards
🏓 ping pong table tennis
🏸 badminton
🥅 goal net
🏒 ice hockey
🏑 field hockey
🏏 cricket
⛳ golf flag
🏹 bow and arrow archery
🎣 fishing
🥊 boxing glove
🥋 martial arts judo karate
🎽 running shirt
🛹 skateboard
⛸️ ice skate
🎿 skis skiing
⛷️ skier
🏂 snowboarder
🏋️ weight lifting gym
🤸 cartwheel gymnastics
🤺 fencing
⛹️ basketball player
🤾 handball
🏌️ golfer
🏄 surfing
🏊 swimming
🚣 rowing boat
🚴 cycling bike
🏆 trophy winner prize
🥇 gold medal first
🥈 silver medal second
🥉 bronze medal third
🏅 sports medal
🎖️ military medal
🎗️ reminder ribbon
🎫 ticket
🎟️ admission tickets
🎪 circus tent
🎭 performing arts theatre masks
🎨 art palette painting
🎬 clapper board movie film
🎤 microphone sing karaoke
🎧 headphones music
🎼 musical score
🎹 piano keyboard
🥁 drum
🎷 saxophone
🎺 trumpet
🎸 guitar
🎻 violin
🎲 dice game
♟️ chess pawn
🎯 direct hit target dart
🎳 bowling
🎮 video game controller gaming
🎰 slot machine casino
🧩 puzzle piece
🎉 party popper tada celebration congratulations
🎊 confetti ball
🎈 balloon party
🎁 gift present
🎀 ribbon bow
🎃 jack o lantern halloween pumpkin
🎆 fireworks
🎇 sparkler
🧨 firecracker
🪁 kite
🎐 wind chime
`,
  travel: `
🚗 car automobile
🚕 taxi
🚙 suv
🚌 bus
🚎 trolleybus
🏎️ racing car
🚓 police car
🚑 ambulance
🚒 fire engine
🚐 minibus van
🚚 delivery truck
🚛 articulated lorry truck
🚜 tractor
🛵 motor scooter
🏍️ motorcycle
🚲 bicycle bike
🛴 kick scooter
🚨 police light siren
🚔 oncoming police car
🚍 oncoming bus
🚘 oncoming car
🚖 oncoming taxi
🚄 high speed train
🚅 bullet train
🚈 light rail
🚂 locomotive steam train
🚆 train
🚇 metro subway
🚊 tram
🚝 monorail
🚞 mountain railway
🚋 tram car
✈️ airplane plane flight
🛫 departure takeoff
🛬 arrival landing
🚀 rocket space launch
🛸 flying saucer ufo
🚁 helicopter
⛵ sailboat
🚤 speedboat
🛥️ motor boat
🚢 ship cruise
⚓ anchor
⛽ fuel pump gas
🚧 construction
🚦 traffic light
🚥 horizontal traffic light
🗺️ world map
🗿 moai statue
🗽 statue of liberty
🗼 tokyo tower
🏰 castle
🏯 japanese castle
🏟️ stadium
🎡 ferris wheel
🎢 roller coaster
🎠 carousel horse
⛲ fountain
⛱️ umbrella on ground beach
🏖️ beach umbrella
🏝️ desert island
🏜️ desert
🌋 volcano
⛰️ mountain
🏔️ snow capped mountain
🏕️ camping tent
⛺ tent
🏠 house home
🏡 house with garden
🏢 office building
🏥 hospital
🏦 bank
🏨 hotel
🏪 convenience store shop
🏫 school
🏭 factory
⛪ church
🕌 mosque
🕍 synagogue
🌃 night with stars city
🌆 cityscape at dusk
🌇 sunset
🌉 bridge at night
🌌 milky way galaxy
🌅 sunrise
🌄 sunrise over mountains
🛤️ railway track
🛣️ motorway road
🧭 compass
⌛ hourglass done
⏳ hourglass not done
⏰ alarm clock
🕐 one oclock clock time
`,
  objects: `
⌚ watch
📱 mobile phone smartphone
📲 phone with arrow
☎️ telephone
📞 telephone receiver call
📟 pager
📠 fax
🔋 battery
🔌 electric plug
💻 laptop computer
🖥️ desktop computer
🖨️ printer
⌨️ keyboard
🖱️ computer mouse
💽 computer disk
💾 floppy disk save
💿 optical disk cd
📀 dvd
📷 camera photo
📸 camera with flash
📹 video camera
🎥 movie camera
📽️ film projector
📺 television tv
📻 radio
🎙️ studio microphone
⏱️ stopwatch
⏲️ timer clock
🕰️ mantelpiece clock
💡 light bulb idea
🔦 flashlight torch
🕯️ candle
🧯 fire extinguisher
💸 money with wings
💵 dollar banknote cash
💶 euro banknote
💷 pound banknote
💰 money bag
💳 credit card payment
💎 gem stone diamond
⚖️ balance scale law
🧰 toolbox
🔧 wrench tool
🔨 hammer tool
⚒️ hammer and pick
🛠️ hammer and wrench tools
⛏️ pick
🔩 nut and bolt
⚙️ gear settings
🧱 brick wall
⛓️ chains
🧲 magnet
🔫 water pistol gun
💣 bomb
🔪 kitchen knife
🗡️ dagger
🛡️ shield
🚬 cigarette smoking
⚰️ coffin
🔮 crystal ball fortune
🧿 nazar amulet evil eye
💈 barber pole
⚗️ alembic chemistry
🔭 telescope
🔬 microscope science
💊 pill medicine
💉 syringe vaccine injection
🧬 dna
🦠 microbe virus germ
🧪 test tube chemistry
🌡️ thermometer temperature
🧹 broom sweep
🧺 basket laundry
🧻 roll of paper toilet
🚽 toilet
🚿 shower
🛁 bathtub bath
🧼 soap
🧽 sponge
🔑 key
🗝️ old key
🚪 door
🛋️ couch and lamp sofa
🛏️ bed
🧸 teddy bear toy
🖼️ framed picture
🛍️ shopping bags
🛒 shopping cart trolley
📦 package box parcel
📫 mailbox
📧 e-mail email
✉️ envelope mail letter
📩 envelope with arrow
📝 memo note write pencil
📁 file folder
📂 open file folder
📅 calendar date
📆 tear off calendar
📈 chart increasing growth
📉 chart decreasing
📊 bar chart statistics
📋 clipboard
📌 pushpin pin
📎 paperclip attachment
📏 straight ruler
✂️ scissors cut
🗑️ wastebasket trash bin
🔒 locked lock closed
🔓 unlocked lock open
🔏 locked with pen
🔐 locked with key secure
📚 books
📖 open book read
🔖 bookmark
📰 newspaper news
📓 notebook
✏️ pencil
🖊️ pen
🖌️ paintbrush
🔍 magnifying glass search
🔎 magnifying glass right
👑 crown king
🎩 top hat
🎓 graduation cap
🧢 billed cap
👓 glasses
🕶️ sunglasses
👔 necktie shirt
👕 t-shirt
👖 jeans
🧣 scarf
🧤 gloves
🧥 coat
👗 dress
👙 bikini
👘 kimono
👜 handbag
🎒 backpack school
👞 man shoe
👟 running shoe sneaker
👠 high heeled shoe
👢 boot
💍 ring wedding engagement
💄 lipstick makeup
`,
  symbols: `
❤️ red heart love
🧡 orange heart
💛 yellow heart
💚 green heart
💙 blue heart
💜 purple heart
🖤 black heart
🤍 white heart
🤎 brown heart
💔 broken heart sad
❣️ heart exclamation
💕 two hearts love
💞 revolving hearts
💓 beating heart
💗 growing heart
💖 sparkling heart
💘 heart with arrow cupid
💝 heart with ribbon gift
💟 heart decoration
💯 hundred points perfect score
💢 anger symbol
💫 dizzy star
💦 sweat droplets water
💨 dashing away wind
💬 speech balloon comment chat
💭 thought balloon thinking
💤 zzz sleep
🕳️ hole
✅ check mark button done yes
☑️ check box
✔️ check mark
❌ cross mark no wrong
❎ cross mark button
➕ plus add
➖ minus
✖️ multiply
➗ divide
❓ question mark red
❔ white question mark
❕ white exclamation mark
❗ exclamation mark red
‼️ double exclamation
⁉️ exclamation question
⚠️ warning caution
🚫 prohibited forbidden no
⛔ no entry stop
🔞 no one under eighteen adult
📵 no mobile phones
🔇 muted speaker silent
🔔 bell notification
🔕 bell with slash muted
📢 loudspeaker announcement
📣 megaphone cheering
➡️ right arrow
⬅️ left arrow
⬆️ up arrow
⬇️ down arrow
↗️ up right arrow
↘️ down right arrow
↙️ down left arrow
↖️ up left arrow
↕️ up down arrow
↔️ left right arrow
↩️ return left arrow back
↪️ right arrow curving
🔄 counterclockwise arrows refresh reload
🔁 repeat loop
🔃 clockwise arrows
🔙 back arrow
🔛 on arrow
🔝 top arrow
🔜 soon arrow
▶️ play button
⏸️ pause button
⏹️ stop button
⏺️ record button
⏩ fast forward
⏪ rewind
🔀 shuffle
🔊 speaker high volume loud
🔉 speaker medium volume
🔈 speaker low volume
🆗 ok button
🆕 new button
🆓 free button
🆒 cool button
🆙 up button
🆘 sos help
♻️ recycling
⚜️ fleur de lis
🔱 trident
✳️ eight spoked asterisk
❇️ sparkle
©️ copyright
®️ registered
™️ trade mark
#️⃣ keycap hash
*️⃣ keycap asterisk
0️⃣ keycap zero
1️⃣ keycap one
2️⃣ keycap two
3️⃣ keycap three
4️⃣ keycap four
5️⃣ keycap five
6️⃣ keycap six
7️⃣ keycap seven
8️⃣ keycap eight
9️⃣ keycap nine
🔟 keycap ten
🔴 red circle
🟠 orange circle
🟡 yellow circle
🟢 green circle
🔵 blue circle
🟣 purple circle
⚫ black circle
⚪ white circle
🟥 red square
🟦 blue square
🟩 green square
⬛ black large square
⬜ white large square
🔶 large orange diamond
🔷 large blue diamond
🔺 red triangle up
🔻 red triangle down
♈ aries
♉ taurus
♊ gemini
♋ cancer
♌ leo
♍ virgo
♎ libra
♏ scorpio
♐ sagittarius
♑ capricorn
♒ aquarius
♓ pisces
☮️ peace symbol
☯️ yin yang
✝️ latin cross
☪️ star and crescent
🕉️ om
✡️ star of david
♾️ infinity
🏧 atm
🚻 restroom
🚾 water closet wc
♿ wheelchair accessible
🅿️ parking
🔰 beginner
`,
  flags: `
🏁 chequered flag finish race
🚩 triangular flag red flag
🎌 crossed flags
🏴 black flag
🏳️ white flag surrender
🏳️‍🌈 rainbow flag pride
🏴‍☠️ pirate flag
🇺🇸 flag united states usa america
🇬🇧 flag united kingdom britain england
🇷🇺 flag russia
🇺🇦 flag ukraine
🇧🇾 flag belarus
🇰🇿 flag kazakhstan
🇩🇪 flag germany
🇫🇷 flag france
🇮🇹 flag italy
🇪🇸 flag spain
🇵🇱 flag poland
🇨🇦 flag canada
🇯🇵 flag japan
🇨🇳 flag china
🇮🇳 flag india
🇧🇷 flag brazil
🇹🇷 flag turkey
🇪🇺 flag european union
🇮🇱 flag israel
`,
};
