// Offline emoji picker for the chat composer and a Copy button on fenced code
// blocks. No network and no images: glyphs come from the system emoji font
// (Segoe UI Emoji on Windows, Noto Color Emoji on Linux). TABLE is generated
// from Unicode emoji-test.txt 15.1: fully-qualified emoji up to E15.0 in CLDR
// order, without skin-tone variants. Sequences the local font draws as several
// glyphs (for example country flags with Segoe UI Emoji) are left out.
const RECENT_STORE='soundstage.recentEmoji.v1', RECENT_MAX=24, BYTES=1024, RESULTS_MAX=200
const SECTIONS=[
  ['recent','Recently used','\u{1F552}'],['people','Smileys & People','\u{1F600}'],['nature','Animals & Nature','\u{1F43B}'],
  ['food','Food & Drink','\u{1F354}'],['activities','Activities','\u26BD'],['travel','Travel & Places','\u{1F697}'],
  ['objects','Objects','\u{1F4A1}'],['symbols','Symbols','\u{1F49C}'],['flags','Flags','\u{1F3C1}']
]
// Extra search words (Discord shortcodes and common terms), keyed by CLDR name.
const ALIASES={
  'thumbs up':'+1 thumbsup like yes','thumbs down':'-1 thumbsdown dislike no','face with tears of joy':'joy lol haha',
  'rolling on the floor laughing':'rofl lmao','red heart':'heart love','party popper':'tada party celebrate',
  'loudly crying face':'sob cry','folded hands':'pray please thanks','thinking face':'thinking hmm','hundred points':'100',
  'waving hand':'wave hi hello bye','grinning face with sweat':'sweat_smile','person shrugging':'shrug',
  'person facepalming':'facepalm','grinning face with smiling eyes':'smile','slightly smiling face':'slight_smile',
  'smiling face with smiling eyes':'blush','smiling face with sunglasses':'sunglasses cool','fire':'lit flame hot',
  'check mark button':'white_check_mark done yes','cross mark':'x no','skull':'dead','clapping hands':'clap',
  'OK hand':'ok','smiling face with heart-eyes':'heart_eyes love','eyes':'look','rocket':'launch ship'
}
const PATHS={
  smile:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M8.5 14.5q3.5 3 7 0M9 9.5v.5M15 9.5v.5',
  copy:'M9 9h11v11H9zM5 15H4V4h11v1',
  done:'m5 12 5 5 9-10'
}
const TABLE=`people
😀	grinning face
😃	grinning face with big eyes
😄	grinning face with smiling eyes
😁	beaming face with smiling eyes
😆	grinning squinting face
😅	grinning face with sweat
🤣	rolling on the floor laughing
😂	face with tears of joy
🙂	slightly smiling face
🙃	upside-down face
🫠	melting face
😉	winking face
😊	smiling face with smiling eyes
😇	smiling face with halo
🥰	smiling face with hearts
😍	smiling face with heart-eyes
🤩	star-struck
😘	face blowing a kiss
😗	kissing face
☺️	smiling face
😚	kissing face with closed eyes
😙	kissing face with smiling eyes
🥲	smiling face with tear
😋	face savoring food
😛	face with tongue
😜	winking face with tongue
🤪	zany face
😝	squinting face with tongue
🤑	money-mouth face
🤗	smiling face with open hands
🤭	face with hand over mouth
🫢	face with open eyes and hand over mouth
🫣	face with peeking eye
🤫	shushing face
🤔	thinking face
🫡	saluting face
🤐	zipper-mouth face
🤨	face with raised eyebrow
😐	neutral face
😑	expressionless face
😶	face without mouth
🫥	dotted line face
😶‍🌫️	face in clouds
😏	smirking face
😒	unamused face
🙄	face with rolling eyes
😬	grimacing face
😮‍💨	face exhaling
🤥	lying face
🫨	shaking face
😌	relieved face
😔	pensive face
😪	sleepy face
🤤	drooling face
😴	sleeping face
😷	face with medical mask
🤒	face with thermometer
🤕	face with head-bandage
🤢	nauseated face
🤮	face vomiting
🤧	sneezing face
🥵	hot face
🥶	cold face
🥴	woozy face
😵	face with crossed-out eyes
😵‍💫	face with spiral eyes
🤯	exploding head
🤠	cowboy hat face
🥳	partying face
🥸	disguised face
😎	smiling face with sunglasses
🤓	nerd face
🧐	face with monocle
😕	confused face
🫤	face with diagonal mouth
😟	worried face
🙁	slightly frowning face
☹️	frowning face
😮	face with open mouth
😯	hushed face
😲	astonished face
😳	flushed face
🥺	pleading face
🥹	face holding back tears
😦	frowning face with open mouth
😧	anguished face
😨	fearful face
😰	anxious face with sweat
😥	sad but relieved face
😢	crying face
😭	loudly crying face
😱	face screaming in fear
😖	confounded face
😣	persevering face
😞	disappointed face
😓	downcast face with sweat
😩	weary face
😫	tired face
🥱	yawning face
😤	face with steam from nose
😡	enraged face
😠	angry face
🤬	face with symbols on mouth
😈	smiling face with horns
👿	angry face with horns
💀	skull
☠️	skull and crossbones
💩	pile of poo
🤡	clown face
👹	ogre
👺	goblin
👻	ghost
👽	alien
👾	alien monster
🤖	robot
😺	grinning cat
😸	grinning cat with smiling eyes
😹	cat with tears of joy
😻	smiling cat with heart-eyes
😼	cat with wry smile
😽	kissing cat
🙀	weary cat
😿	crying cat
😾	pouting cat
🙈	see-no-evil monkey
🙉	hear-no-evil monkey
🙊	speak-no-evil monkey
💌	love letter
💘	heart with arrow
💝	heart with ribbon
💖	sparkling heart
💗	growing heart
💓	beating heart
💞	revolving hearts
💕	two hearts
💟	heart decoration
❣️	heart exclamation
💔	broken heart
❤️‍🔥	heart on fire
❤️‍🩹	mending heart
❤️	red heart
🩷	pink heart
🧡	orange heart
💛	yellow heart
💚	green heart
💙	blue heart
🩵	light blue heart
💜	purple heart
🤎	brown heart
🖤	black heart
🩶	grey heart
🤍	white heart
💋	kiss mark
💯	hundred points
💢	anger symbol
💥	collision
💫	dizzy
💦	sweat droplets
💨	dashing away
🕳️	hole
💬	speech balloon
👁️‍🗨️	eye in speech bubble
🗨️	left speech bubble
🗯️	right anger bubble
💭	thought balloon
💤	ZZZ
👋	waving hand
🤚	raised back of hand
🖐️	hand with fingers splayed
✋	raised hand
🖖	vulcan salute
🫱	rightwards hand
🫲	leftwards hand
🫳	palm down hand
🫴	palm up hand
🫷	leftwards pushing hand
🫸	rightwards pushing hand
👌	OK hand
🤌	pinched fingers
🤏	pinching hand
✌️	victory hand
🤞	crossed fingers
🫰	hand with index finger and thumb crossed
🤟	love-you gesture
🤘	sign of the horns
🤙	call me hand
👈	backhand index pointing left
👉	backhand index pointing right
👆	backhand index pointing up
🖕	middle finger
👇	backhand index pointing down
☝️	index pointing up
🫵	index pointing at the viewer
👍	thumbs up
👎	thumbs down
✊	raised fist
👊	oncoming fist
🤛	left-facing fist
🤜	right-facing fist
👏	clapping hands
🙌	raising hands
🫶	heart hands
👐	open hands
🤲	palms up together
🤝	handshake
🙏	folded hands
✍️	writing hand
💅	nail polish
🤳	selfie
💪	flexed biceps
🦾	mechanical arm
🦿	mechanical leg
🦵	leg
🦶	foot
👂	ear
🦻	ear with hearing aid
👃	nose
🧠	brain
🫀	anatomical heart
🫁	lungs
🦷	tooth
🦴	bone
👀	eyes
👁️	eye
👅	tongue
👄	mouth
🫦	biting lip
👶	baby
🧒	child
👦	boy
👧	girl
🧑	person
👱	person: blond hair
👨	man
🧔	person: beard
🧔‍♂️	man: beard
🧔‍♀️	woman: beard
👨‍🦰	man: red hair
👨‍🦱	man: curly hair
👨‍🦳	man: white hair
👨‍🦲	man: bald
👩	woman
👩‍🦰	woman: red hair
🧑‍🦰	person: red hair
👩‍🦱	woman: curly hair
🧑‍🦱	person: curly hair
👩‍🦳	woman: white hair
🧑‍🦳	person: white hair
👩‍🦲	woman: bald
🧑‍🦲	person: bald
👱‍♀️	woman: blond hair
👱‍♂️	man: blond hair
🧓	older person
👴	old man
👵	old woman
🙍	person frowning
🙍‍♂️	man frowning
🙍‍♀️	woman frowning
🙎	person pouting
🙎‍♂️	man pouting
🙎‍♀️	woman pouting
🙅	person gesturing NO
🙅‍♂️	man gesturing NO
🙅‍♀️	woman gesturing NO
🙆	person gesturing OK
🙆‍♂️	man gesturing OK
🙆‍♀️	woman gesturing OK
💁	person tipping hand
💁‍♂️	man tipping hand
💁‍♀️	woman tipping hand
🙋	person raising hand
🙋‍♂️	man raising hand
🙋‍♀️	woman raising hand
🧏	deaf person
🧏‍♂️	deaf man
🧏‍♀️	deaf woman
🙇	person bowing
🙇‍♂️	man bowing
🙇‍♀️	woman bowing
🤦	person facepalming
🤦‍♂️	man facepalming
🤦‍♀️	woman facepalming
🤷	person shrugging
🤷‍♂️	man shrugging
🤷‍♀️	woman shrugging
🧑‍⚕️	health worker
👨‍⚕️	man health worker
👩‍⚕️	woman health worker
🧑‍🎓	student
👨‍🎓	man student
👩‍🎓	woman student
🧑‍🏫	teacher
👨‍🏫	man teacher
👩‍🏫	woman teacher
🧑‍⚖️	judge
👨‍⚖️	man judge
👩‍⚖️	woman judge
🧑‍🌾	farmer
👨‍🌾	man farmer
👩‍🌾	woman farmer
🧑‍🍳	cook
👨‍🍳	man cook
👩‍🍳	woman cook
🧑‍🔧	mechanic
👨‍🔧	man mechanic
👩‍🔧	woman mechanic
🧑‍🏭	factory worker
👨‍🏭	man factory worker
👩‍🏭	woman factory worker
🧑‍💼	office worker
👨‍💼	man office worker
👩‍💼	woman office worker
🧑‍🔬	scientist
👨‍🔬	man scientist
👩‍🔬	woman scientist
🧑‍💻	technologist
👨‍💻	man technologist
👩‍💻	woman technologist
🧑‍🎤	singer
👨‍🎤	man singer
👩‍🎤	woman singer
🧑‍🎨	artist
👨‍🎨	man artist
👩‍🎨	woman artist
🧑‍✈️	pilot
👨‍✈️	man pilot
👩‍✈️	woman pilot
🧑‍🚀	astronaut
👨‍🚀	man astronaut
👩‍🚀	woman astronaut
🧑‍🚒	firefighter
👨‍🚒	man firefighter
👩‍🚒	woman firefighter
👮	police officer
👮‍♂️	man police officer
👮‍♀️	woman police officer
🕵️	detective
🕵️‍♂️	man detective
🕵️‍♀️	woman detective
💂	guard
💂‍♂️	man guard
💂‍♀️	woman guard
🥷	ninja
👷	construction worker
👷‍♂️	man construction worker
👷‍♀️	woman construction worker
🫅	person with crown
🤴	prince
👸	princess
👳	person wearing turban
👳‍♂️	man wearing turban
👳‍♀️	woman wearing turban
👲	person with skullcap
🧕	woman with headscarf
🤵	person in tuxedo
🤵‍♂️	man in tuxedo
🤵‍♀️	woman in tuxedo
👰	person with veil
👰‍♂️	man with veil
👰‍♀️	woman with veil
🤰	pregnant woman
🫃	pregnant man
🫄	pregnant person
🤱	breast-feeding
👩‍🍼	woman feeding baby
👨‍🍼	man feeding baby
🧑‍🍼	person feeding baby
👼	baby angel
🎅	Santa Claus
🤶	Mrs. Claus
🧑‍🎄	mx claus
🦸	superhero
🦸‍♂️	man superhero
🦸‍♀️	woman superhero
🦹	supervillain
🦹‍♂️	man supervillain
🦹‍♀️	woman supervillain
🧙	mage
🧙‍♂️	man mage
🧙‍♀️	woman mage
🧚	fairy
🧚‍♂️	man fairy
🧚‍♀️	woman fairy
🧛	vampire
🧛‍♂️	man vampire
🧛‍♀️	woman vampire
🧜	merperson
🧜‍♂️	merman
🧜‍♀️	mermaid
🧝	elf
🧝‍♂️	man elf
🧝‍♀️	woman elf
🧞	genie
🧞‍♂️	man genie
🧞‍♀️	woman genie
🧟	zombie
🧟‍♂️	man zombie
🧟‍♀️	woman zombie
🧌	troll
💆	person getting massage
💆‍♂️	man getting massage
💆‍♀️	woman getting massage
💇	person getting haircut
💇‍♂️	man getting haircut
💇‍♀️	woman getting haircut
🚶	person walking
🚶‍♂️	man walking
🚶‍♀️	woman walking
🧍	person standing
🧍‍♂️	man standing
🧍‍♀️	woman standing
🧎	person kneeling
🧎‍♂️	man kneeling
🧎‍♀️	woman kneeling
🧑‍🦯	person with white cane
👨‍🦯	man with white cane
👩‍🦯	woman with white cane
🧑‍🦼	person in motorized wheelchair
👨‍🦼	man in motorized wheelchair
👩‍🦼	woman in motorized wheelchair
🧑‍🦽	person in manual wheelchair
👨‍🦽	man in manual wheelchair
👩‍🦽	woman in manual wheelchair
🏃	person running
🏃‍♂️	man running
🏃‍♀️	woman running
💃	woman dancing
🕺	man dancing
🕴️	person in suit levitating
👯	people with bunny ears
👯‍♂️	men with bunny ears
👯‍♀️	women with bunny ears
🧖	person in steamy room
🧖‍♂️	man in steamy room
🧖‍♀️	woman in steamy room
🧗	person climbing
🧗‍♂️	man climbing
🧗‍♀️	woman climbing
🤺	person fencing
🏇	horse racing
⛷️	skier
🏂	snowboarder
🏌️	person golfing
🏌️‍♂️	man golfing
🏌️‍♀️	woman golfing
🏄	person surfing
🏄‍♂️	man surfing
🏄‍♀️	woman surfing
🚣	person rowing boat
🚣‍♂️	man rowing boat
🚣‍♀️	woman rowing boat
🏊	person swimming
🏊‍♂️	man swimming
🏊‍♀️	woman swimming
⛹️	person bouncing ball
⛹️‍♂️	man bouncing ball
⛹️‍♀️	woman bouncing ball
🏋️	person lifting weights
🏋️‍♂️	man lifting weights
🏋️‍♀️	woman lifting weights
🚴	person biking
🚴‍♂️	man biking
🚴‍♀️	woman biking
🚵	person mountain biking
🚵‍♂️	man mountain biking
🚵‍♀️	woman mountain biking
🤸	person cartwheeling
🤸‍♂️	man cartwheeling
🤸‍♀️	woman cartwheeling
🤼	people wrestling
🤼‍♂️	men wrestling
🤼‍♀️	women wrestling
🤽	person playing water polo
🤽‍♂️	man playing water polo
🤽‍♀️	woman playing water polo
🤾	person playing handball
🤾‍♂️	man playing handball
🤾‍♀️	woman playing handball
🤹	person juggling
🤹‍♂️	man juggling
🤹‍♀️	woman juggling
🧘	person in lotus position
🧘‍♂️	man in lotus position
🧘‍♀️	woman in lotus position
🛀	person taking bath
🛌	person in bed
🧑‍🤝‍🧑	people holding hands
👭	women holding hands
👫	woman and man holding hands
👬	men holding hands
💏	kiss
👩‍❤️‍💋‍👨	kiss: woman, man
👨‍❤️‍💋‍👨	kiss: man, man
👩‍❤️‍💋‍👩	kiss: woman, woman
💑	couple with heart
👩‍❤️‍👨	couple with heart: woman, man
👨‍❤️‍👨	couple with heart: man, man
👩‍❤️‍👩	couple with heart: woman, woman
👨‍👩‍👦	family: man, woman, boy
👨‍👩‍👧	family: man, woman, girl
👨‍👩‍👧‍👦	family: man, woman, girl, boy
👨‍👩‍👦‍👦	family: man, woman, boy, boy
👨‍👩‍👧‍👧	family: man, woman, girl, girl
👨‍👨‍👦	family: man, man, boy
👨‍👨‍👧	family: man, man, girl
👨‍👨‍👧‍👦	family: man, man, girl, boy
👨‍👨‍👦‍👦	family: man, man, boy, boy
👨‍👨‍👧‍👧	family: man, man, girl, girl
👩‍👩‍👦	family: woman, woman, boy
👩‍👩‍👧	family: woman, woman, girl
👩‍👩‍👧‍👦	family: woman, woman, girl, boy
👩‍👩‍👦‍👦	family: woman, woman, boy, boy
👩‍👩‍👧‍👧	family: woman, woman, girl, girl
👨‍👦	family: man, boy
👨‍👦‍👦	family: man, boy, boy
👨‍👧	family: man, girl
👨‍👧‍👦	family: man, girl, boy
👨‍👧‍👧	family: man, girl, girl
👩‍👦	family: woman, boy
👩‍👦‍👦	family: woman, boy, boy
👩‍👧	family: woman, girl
👩‍👧‍👦	family: woman, girl, boy
👩‍👧‍👧	family: woman, girl, girl
🗣️	speaking head
👤	bust in silhouette
👥	busts in silhouette
🫂	people hugging
👪	family
👣	footprints

nature
🐵	monkey face
🐒	monkey
🦍	gorilla
🦧	orangutan
🐶	dog face
🐕	dog
🦮	guide dog
🐕‍🦺	service dog
🐩	poodle
🐺	wolf
🦊	fox
🦝	raccoon
🐱	cat face
🐈	cat
🐈‍⬛	black cat
🦁	lion
🐯	tiger face
🐅	tiger
🐆	leopard
🐴	horse face
🫎	moose
🫏	donkey
🐎	horse
🦄	unicorn
🦓	zebra
🦌	deer
🦬	bison
🐮	cow face
🐂	ox
🐃	water buffalo
🐄	cow
🐷	pig face
🐖	pig
🐗	boar
🐽	pig nose
🐏	ram
🐑	ewe
🐐	goat
🐪	camel
🐫	two-hump camel
🦙	llama
🦒	giraffe
🐘	elephant
🦣	mammoth
🦏	rhinoceros
🦛	hippopotamus
🐭	mouse face
🐁	mouse
🐀	rat
🐹	hamster
🐰	rabbit face
🐇	rabbit
🐿️	chipmunk
🦫	beaver
🦔	hedgehog
🦇	bat
🐻	bear
🐻‍❄️	polar bear
🐨	koala
🐼	panda
🦥	sloth
🦦	otter
🦨	skunk
🦘	kangaroo
🦡	badger
🐾	paw prints
🦃	turkey
🐔	chicken
🐓	rooster
🐣	hatching chick
🐤	baby chick
🐥	front-facing baby chick
🐦	bird
🐧	penguin
🕊️	dove
🦅	eagle
🦆	duck
🦢	swan
🦉	owl
🦤	dodo
🪶	feather
🦩	flamingo
🦚	peacock
🦜	parrot
🪽	wing
🐦‍⬛	black bird
🪿	goose
🐸	frog
🐊	crocodile
🐢	turtle
🦎	lizard
🐍	snake
🐲	dragon face
🐉	dragon
🦕	sauropod
🦖	T-Rex
🐳	spouting whale
🐋	whale
🐬	dolphin
🦭	seal
🐟	fish
🐠	tropical fish
🐡	blowfish
🦈	shark
🐙	octopus
🐚	spiral shell
🪸	coral
🪼	jellyfish
🐌	snail
🦋	butterfly
🐛	bug
🐜	ant
🐝	honeybee
🪲	beetle
🐞	lady beetle
🦗	cricket
🪳	cockroach
🕷️	spider
🕸️	spider web
🦂	scorpion
🦟	mosquito
🪰	fly
🪱	worm
🦠	microbe
💐	bouquet
🌸	cherry blossom
💮	white flower
🪷	lotus
🏵️	rosette
🌹	rose
🥀	wilted flower
🌺	hibiscus
🌻	sunflower
🌼	blossom
🌷	tulip
🪻	hyacinth
🌱	seedling
🪴	potted plant
🌲	evergreen tree
🌳	deciduous tree
🌴	palm tree
🌵	cactus
🌾	sheaf of rice
🌿	herb
☘️	shamrock
🍀	four leaf clover
🍁	maple leaf
🍂	fallen leaf
🍃	leaf fluttering in wind
🪹	empty nest
🪺	nest with eggs
🍄	mushroom

food
🍇	grapes
🍈	melon
🍉	watermelon
🍊	tangerine
🍋	lemon
🍌	banana
🍍	pineapple
🥭	mango
🍎	red apple
🍏	green apple
🍐	pear
🍑	peach
🍒	cherries
🍓	strawberry
🫐	blueberries
🥝	kiwi fruit
🍅	tomato
🫒	olive
🥥	coconut
🥑	avocado
🍆	eggplant
🥔	potato
🥕	carrot
🌽	ear of corn
🌶️	hot pepper
🫑	bell pepper
🥒	cucumber
🥬	leafy green
🥦	broccoli
🧄	garlic
🧅	onion
🥜	peanuts
🫘	beans
🌰	chestnut
🫚	ginger root
🫛	pea pod
🍞	bread
🥐	croissant
🥖	baguette bread
🫓	flatbread
🥨	pretzel
🥯	bagel
🥞	pancakes
🧇	waffle
🧀	cheese wedge
🍖	meat on bone
🍗	poultry leg
🥩	cut of meat
🥓	bacon
🍔	hamburger
🍟	french fries
🍕	pizza
🌭	hot dog
🥪	sandwich
🌮	taco
🌯	burrito
🫔	tamale
🥙	stuffed flatbread
🧆	falafel
🥚	egg
🍳	cooking
🥘	shallow pan of food
🍲	pot of food
🫕	fondue
🥣	bowl with spoon
🥗	green salad
🍿	popcorn
🧈	butter
🧂	salt
🥫	canned food
🍱	bento box
🍘	rice cracker
🍙	rice ball
🍚	cooked rice
🍛	curry rice
🍜	steaming bowl
🍝	spaghetti
🍠	roasted sweet potato
🍢	oden
🍣	sushi
🍤	fried shrimp
🍥	fish cake with swirl
🥮	moon cake
🍡	dango
🥟	dumpling
🥠	fortune cookie
🥡	takeout box
🦀	crab
🦞	lobster
🦐	shrimp
🦑	squid
🦪	oyster
🍦	soft ice cream
🍧	shaved ice
🍨	ice cream
🍩	doughnut
🍪	cookie
🎂	birthday cake
🍰	shortcake
🧁	cupcake
🥧	pie
🍫	chocolate bar
🍬	candy
🍭	lollipop
🍮	custard
🍯	honey pot
🍼	baby bottle
🥛	glass of milk
☕	hot beverage
🫖	teapot
🍵	teacup without handle
🍶	sake
🍾	bottle with popping cork
🍷	wine glass
🍸	cocktail glass
🍹	tropical drink
🍺	beer mug
🍻	clinking beer mugs
🥂	clinking glasses
🥃	tumbler glass
🫗	pouring liquid
🥤	cup with straw
🧋	bubble tea
🧃	beverage box
🧉	mate
🧊	ice
🥢	chopsticks
🍽️	fork and knife with plate
🍴	fork and knife
🥄	spoon
🔪	kitchen knife
🫙	jar
🏺	amphora

activities
🎃	jack-o-lantern
🎄	Christmas tree
🎆	fireworks
🎇	sparkler
🧨	firecracker
✨	sparkles
🎈	balloon
🎉	party popper
🎊	confetti ball
🎋	tanabata tree
🎍	pine decoration
🎎	Japanese dolls
🎏	carp streamer
🎐	wind chime
🎑	moon viewing ceremony
🧧	red envelope
🎀	ribbon
🎁	wrapped gift
🎗️	reminder ribbon
🎟️	admission tickets
🎫	ticket
🎖️	military medal
🏆	trophy
🏅	sports medal
🥇	1st place medal
🥈	2nd place medal
🥉	3rd place medal
⚽	soccer ball
⚾	baseball
🥎	softball
🏀	basketball
🏐	volleyball
🏈	american football
🏉	rugby football
🎾	tennis
🥏	flying disc
🎳	bowling
🏏	cricket game
🏑	field hockey
🏒	ice hockey
🥍	lacrosse
🏓	ping pong
🏸	badminton
🥊	boxing glove
🥋	martial arts uniform
🥅	goal net
⛳	flag in hole
⛸️	ice skate
🎣	fishing pole
🤿	diving mask
🎽	running shirt
🎿	skis
🛷	sled
🥌	curling stone
🎯	bullseye
🪀	yo-yo
🪁	kite
🔫	water pistol
🎱	pool 8 ball
🔮	crystal ball
🪄	magic wand
🎮	video game
🕹️	joystick
🎰	slot machine
🎲	game die
🧩	puzzle piece
🧸	teddy bear
🪅	piñata
🪩	mirror ball
🪆	nesting dolls
♠️	spade suit
♥️	heart suit
♦️	diamond suit
♣️	club suit
♟️	chess pawn
🃏	joker
🀄	mahjong red dragon
🎴	flower playing cards
🎭	performing arts
🖼️	framed picture
🎨	artist palette
🧵	thread
🪡	sewing needle
🧶	yarn
🪢	knot

travel
🌍	globe showing Europe-Africa
🌎	globe showing Americas
🌏	globe showing Asia-Australia
🌐	globe with meridians
🗺️	world map
🗾	map of Japan
🧭	compass
🏔️	snow-capped mountain
⛰️	mountain
🌋	volcano
🗻	mount fuji
🏕️	camping
🏖️	beach with umbrella
🏜️	desert
🏝️	desert island
🏞️	national park
🏟️	stadium
🏛️	classical building
🏗️	building construction
🧱	brick
🪨	rock
🪵	wood
🛖	hut
🏘️	houses
🏚️	derelict house
🏠	house
🏡	house with garden
🏢	office building
🏣	Japanese post office
🏤	post office
🏥	hospital
🏦	bank
🏨	hotel
🏩	love hotel
🏪	convenience store
🏫	school
🏬	department store
🏭	factory
🏯	Japanese castle
🏰	castle
💒	wedding
🗼	Tokyo tower
🗽	Statue of Liberty
⛪	church
🕌	mosque
🛕	hindu temple
🕍	synagogue
⛩️	shinto shrine
🕋	kaaba
⛲	fountain
⛺	tent
🌁	foggy
🌃	night with stars
🏙️	cityscape
🌄	sunrise over mountains
🌅	sunrise
🌆	cityscape at dusk
🌇	sunset
🌉	bridge at night
♨️	hot springs
🎠	carousel horse
🛝	playground slide
🎡	ferris wheel
🎢	roller coaster
💈	barber pole
🎪	circus tent
🚂	locomotive
🚃	railway car
🚄	high-speed train
🚅	bullet train
🚆	train
🚇	metro
🚈	light rail
🚉	station
🚊	tram
🚝	monorail
🚞	mountain railway
🚋	tram car
🚌	bus
🚍	oncoming bus
🚎	trolleybus
🚐	minibus
🚑	ambulance
🚒	fire engine
🚓	police car
🚔	oncoming police car
🚕	taxi
🚖	oncoming taxi
🚗	automobile
🚘	oncoming automobile
🚙	sport utility vehicle
🛻	pickup truck
🚚	delivery truck
🚛	articulated lorry
🚜	tractor
🏎️	racing car
🏍️	motorcycle
🛵	motor scooter
🦽	manual wheelchair
🦼	motorized wheelchair
🛺	auto rickshaw
🚲	bicycle
🛴	kick scooter
🛹	skateboard
🛼	roller skate
🚏	bus stop
🛣️	motorway
🛤️	railway track
🛢️	oil drum
⛽	fuel pump
🛞	wheel
🚨	police car light
🚥	horizontal traffic light
🚦	vertical traffic light
🛑	stop sign
🚧	construction
⚓	anchor
🛟	ring buoy
⛵	sailboat
🛶	canoe
🚤	speedboat
🛳️	passenger ship
⛴️	ferry
🛥️	motor boat
🚢	ship
✈️	airplane
🛩️	small airplane
🛫	airplane departure
🛬	airplane arrival
🪂	parachute
💺	seat
🚁	helicopter
🚟	suspension railway
🚠	mountain cableway
🚡	aerial tramway
🛰️	satellite
🚀	rocket
🛸	flying saucer
🛎️	bellhop bell
🧳	luggage
⌛	hourglass done
⏳	hourglass not done
⌚	watch
⏰	alarm clock
⏱️	stopwatch
⏲️	timer clock
🕰️	mantelpiece clock
🕛	twelve o’clock
🕧	twelve-thirty
🕐	one o’clock
🕜	one-thirty
🕑	two o’clock
🕝	two-thirty
🕒	three o’clock
🕞	three-thirty
🕓	four o’clock
🕟	four-thirty
🕔	five o’clock
🕠	five-thirty
🕕	six o’clock
🕡	six-thirty
🕖	seven o’clock
🕢	seven-thirty
🕗	eight o’clock
🕣	eight-thirty
🕘	nine o’clock
🕤	nine-thirty
🕙	ten o’clock
🕥	ten-thirty
🕚	eleven o’clock
🕦	eleven-thirty
🌑	new moon
🌒	waxing crescent moon
🌓	first quarter moon
🌔	waxing gibbous moon
🌕	full moon
🌖	waning gibbous moon
🌗	last quarter moon
🌘	waning crescent moon
🌙	crescent moon
🌚	new moon face
🌛	first quarter moon face
🌜	last quarter moon face
🌡️	thermometer
☀️	sun
🌝	full moon face
🌞	sun with face
🪐	ringed planet
⭐	star
🌟	glowing star
🌠	shooting star
🌌	milky way
☁️	cloud
⛅	sun behind cloud
⛈️	cloud with lightning and rain
🌤️	sun behind small cloud
🌥️	sun behind large cloud
🌦️	sun behind rain cloud
🌧️	cloud with rain
🌨️	cloud with snow
🌩️	cloud with lightning
🌪️	tornado
🌫️	fog
🌬️	wind face
🌀	cyclone
🌈	rainbow
🌂	closed umbrella
☂️	umbrella
☔	umbrella with rain drops
⛱️	umbrella on ground
⚡	high voltage
❄️	snowflake
☃️	snowman
⛄	snowman without snow
☄️	comet
🔥	fire
💧	droplet
🌊	water wave

objects
👓	glasses
🕶️	sunglasses
🥽	goggles
🥼	lab coat
🦺	safety vest
👔	necktie
👕	t-shirt
👖	jeans
🧣	scarf
🧤	gloves
🧥	coat
🧦	socks
👗	dress
👘	kimono
🥻	sari
🩱	one-piece swimsuit
🩲	briefs
🩳	shorts
👙	bikini
👚	woman’s clothes
🪭	folding hand fan
👛	purse
👜	handbag
👝	clutch bag
🛍️	shopping bags
🎒	backpack
🩴	thong sandal
👞	man’s shoe
👟	running shoe
🥾	hiking boot
🥿	flat shoe
👠	high-heeled shoe
👡	woman’s sandal
🩰	ballet shoes
👢	woman’s boot
🪮	hair pick
👑	crown
👒	woman’s hat
🎩	top hat
🎓	graduation cap
🧢	billed cap
🪖	military helmet
⛑️	rescue worker’s helmet
📿	prayer beads
💄	lipstick
💍	ring
💎	gem stone
🔇	muted speaker
🔈	speaker low volume
🔉	speaker medium volume
🔊	speaker high volume
📢	loudspeaker
📣	megaphone
📯	postal horn
🔔	bell
🔕	bell with slash
🎼	musical score
🎵	musical note
🎶	musical notes
🎙️	studio microphone
🎚️	level slider
🎛️	control knobs
🎤	microphone
🎧	headphone
📻	radio
🎷	saxophone
🪗	accordion
🎸	guitar
🎹	musical keyboard
🎺	trumpet
🎻	violin
🪕	banjo
🥁	drum
🪘	long drum
🪇	maracas
🪈	flute
📱	mobile phone
📲	mobile phone with arrow
☎️	telephone
📞	telephone receiver
📟	pager
📠	fax machine
🔋	battery
🪫	low battery
🔌	electric plug
💻	laptop
🖥️	desktop computer
🖨️	printer
⌨️	keyboard
🖱️	computer mouse
🖲️	trackball
💽	computer disk
💾	floppy disk
💿	optical disk
📀	dvd
🧮	abacus
🎥	movie camera
🎞️	film frames
📽️	film projector
🎬	clapper board
📺	television
📷	camera
📸	camera with flash
📹	video camera
📼	videocassette
🔍	magnifying glass tilted left
🔎	magnifying glass tilted right
🕯️	candle
💡	light bulb
🔦	flashlight
🏮	red paper lantern
🪔	diya lamp
📔	notebook with decorative cover
📕	closed book
📖	open book
📗	green book
📘	blue book
📙	orange book
📚	books
📓	notebook
📒	ledger
📃	page with curl
📜	scroll
📄	page facing up
📰	newspaper
🗞️	rolled-up newspaper
📑	bookmark tabs
🔖	bookmark
🏷️	label
💰	money bag
🪙	coin
💴	yen banknote
💵	dollar banknote
💶	euro banknote
💷	pound banknote
💸	money with wings
💳	credit card
🧾	receipt
💹	chart increasing with yen
✉️	envelope
📧	e-mail
📨	incoming envelope
📩	envelope with arrow
📤	outbox tray
📥	inbox tray
📦	package
📫	closed mailbox with raised flag
📪	closed mailbox with lowered flag
📬	open mailbox with raised flag
📭	open mailbox with lowered flag
📮	postbox
🗳️	ballot box with ballot
✏️	pencil
✒️	black nib
🖋️	fountain pen
🖊️	pen
🖌️	paintbrush
🖍️	crayon
📝	memo
💼	briefcase
📁	file folder
📂	open file folder
🗂️	card index dividers
📅	calendar
📆	tear-off calendar
🗒️	spiral notepad
🗓️	spiral calendar
📇	card index
📈	chart increasing
📉	chart decreasing
📊	bar chart
📋	clipboard
📌	pushpin
📍	round pushpin
📎	paperclip
🖇️	linked paperclips
📏	straight ruler
📐	triangular ruler
✂️	scissors
🗃️	card file box
🗄️	file cabinet
🗑️	wastebasket
🔒	locked
🔓	unlocked
🔏	locked with pen
🔐	locked with key
🔑	key
🗝️	old key
🔨	hammer
🪓	axe
⛏️	pick
⚒️	hammer and pick
🛠️	hammer and wrench
🗡️	dagger
⚔️	crossed swords
💣	bomb
🪃	boomerang
🏹	bow and arrow
🛡️	shield
🪚	carpentry saw
🔧	wrench
🪛	screwdriver
🔩	nut and bolt
⚙️	gear
🗜️	clamp
⚖️	balance scale
🦯	white cane
🔗	link
⛓️	chains
🪝	hook
🧰	toolbox
🧲	magnet
🪜	ladder
⚗️	alembic
🧪	test tube
🧫	petri dish
🧬	dna
🔬	microscope
🔭	telescope
📡	satellite antenna
💉	syringe
🩸	drop of blood
💊	pill
🩹	adhesive bandage
🩼	crutch
🩺	stethoscope
🩻	x-ray
🚪	door
🛗	elevator
🪞	mirror
🪟	window
🛏️	bed
🛋️	couch and lamp
🪑	chair
🚽	toilet
🪠	plunger
🚿	shower
🛁	bathtub
🪤	mouse trap
🪒	razor
🧴	lotion bottle
🧷	safety pin
🧹	broom
🧺	basket
🧻	roll of paper
🪣	bucket
🧼	soap
🫧	bubbles
🪥	toothbrush
🧽	sponge
🧯	fire extinguisher
🛒	shopping cart
🚬	cigarette
⚰️	coffin
🪦	headstone
⚱️	funeral urn
🧿	nazar amulet
🪬	hamsa
🗿	moai
🪧	placard
🪪	identification card

symbols
🏧	ATM sign
🚮	litter in bin sign
🚰	potable water
♿	wheelchair symbol
🚹	men’s room
🚺	women’s room
🚻	restroom
🚼	baby symbol
🚾	water closet
🛂	passport control
🛃	customs
🛄	baggage claim
🛅	left luggage
⚠️	warning
🚸	children crossing
⛔	no entry
🚫	prohibited
🚳	no bicycles
🚭	no smoking
🚯	no littering
🚱	non-potable water
🚷	no pedestrians
📵	no mobile phones
🔞	no one under eighteen
☢️	radioactive
☣️	biohazard
⬆️	up arrow
↗️	up-right arrow
➡️	right arrow
↘️	down-right arrow
⬇️	down arrow
↙️	down-left arrow
⬅️	left arrow
↖️	up-left arrow
↕️	up-down arrow
↔️	left-right arrow
↩️	right arrow curving left
↪️	left arrow curving right
⤴️	right arrow curving up
⤵️	right arrow curving down
🔃	clockwise vertical arrows
🔄	counterclockwise arrows button
🔙	BACK arrow
🔚	END arrow
🔛	ON! arrow
🔜	SOON arrow
🔝	TOP arrow
🛐	place of worship
⚛️	atom symbol
🕉️	om
✡️	star of David
☸️	wheel of dharma
☯️	yin yang
✝️	latin cross
☦️	orthodox cross
☪️	star and crescent
☮️	peace symbol
🕎	menorah
🔯	dotted six-pointed star
🪯	khanda
♈	Aries
♉	Taurus
♊	Gemini
♋	Cancer
♌	Leo
♍	Virgo
♎	Libra
♏	Scorpio
♐	Sagittarius
♑	Capricorn
♒	Aquarius
♓	Pisces
⛎	Ophiuchus
🔀	shuffle tracks button
🔁	repeat button
🔂	repeat single button
▶️	play button
⏩	fast-forward button
⏭️	next track button
⏯️	play or pause button
◀️	reverse button
⏪	fast reverse button
⏮️	last track button
🔼	upwards button
⏫	fast up button
🔽	downwards button
⏬	fast down button
⏸️	pause button
⏹️	stop button
⏺️	record button
⏏️	eject button
🎦	cinema
🔅	dim button
🔆	bright button
📶	antenna bars
🛜	wireless
📳	vibration mode
📴	mobile phone off
♀️	female sign
♂️	male sign
⚧️	transgender symbol
✖️	multiply
➕	plus
➖	minus
➗	divide
🟰	heavy equals sign
♾️	infinity
‼️	double exclamation mark
⁉️	exclamation question mark
❓	red question mark
❔	white question mark
❕	white exclamation mark
❗	red exclamation mark
〰️	wavy dash
💱	currency exchange
💲	heavy dollar sign
⚕️	medical symbol
♻️	recycling symbol
⚜️	fleur-de-lis
🔱	trident emblem
📛	name badge
🔰	Japanese symbol for beginner
⭕	hollow red circle
✅	check mark button
☑️	check box with check
✔️	check mark
❌	cross mark
❎	cross mark button
➰	curly loop
➿	double curly loop
〽️	part alternation mark
✳️	eight-spoked asterisk
✴️	eight-pointed star
❇️	sparkle
©️	copyright
®️	registered
™️	trade mark
#️⃣	keycap: #
*️⃣	keycap: *
0️⃣	keycap: 0
1️⃣	keycap: 1
2️⃣	keycap: 2
3️⃣	keycap: 3
4️⃣	keycap: 4
5️⃣	keycap: 5
6️⃣	keycap: 6
7️⃣	keycap: 7
8️⃣	keycap: 8
9️⃣	keycap: 9
🔟	keycap: 10
🔠	input latin uppercase
🔡	input latin lowercase
🔢	input numbers
🔣	input symbols
🔤	input latin letters
🅰️	A button (blood type)
🆎	AB button (blood type)
🅱️	B button (blood type)
🆑	CL button
🆒	COOL button
🆓	FREE button
ℹ️	information
🆔	ID button
Ⓜ️	circled M
🆕	NEW button
🆖	NG button
🅾️	O button (blood type)
🆗	OK button
🅿️	P button
🆘	SOS button
🆙	UP! button
🆚	VS button
🈁	Japanese "here" button
🈂️	Japanese "service charge" button
🈷️	Japanese "monthly amount" button
🈶	Japanese "not free of charge" button
🈯	Japanese "reserved" button
🉐	Japanese "bargain" button
🈹	Japanese "discount" button
🈚	Japanese "free of charge" button
🈲	Japanese "prohibited" button
🉑	Japanese "acceptable" button
🈸	Japanese "application" button
🈴	Japanese "passing grade" button
🈳	Japanese "vacancy" button
㊗️	Japanese "congratulations" button
㊙️	Japanese "secret" button
🈺	Japanese "open for business" button
🈵	Japanese "no vacancy" button
🔴	red circle
🟠	orange circle
🟡	yellow circle
🟢	green circle
🔵	blue circle
🟣	purple circle
🟤	brown circle
⚫	black circle
⚪	white circle
🟥	red square
🟧	orange square
🟨	yellow square
🟩	green square
🟦	blue square
🟪	purple square
🟫	brown square
⬛	black large square
⬜	white large square
◼️	black medium square
◻️	white medium square
◾	black medium-small square
◽	white medium-small square
▪️	black small square
▫️	white small square
🔶	large orange diamond
🔷	large blue diamond
🔸	small orange diamond
🔹	small blue diamond
🔺	red triangle pointed up
🔻	red triangle pointed down
💠	diamond with a dot
🔘	radio button
🔳	white square button
🔲	black square button

flags
🏁	chequered flag
🚩	triangular flag
🎌	crossed flags
🏴	black flag
🏳️	white flag
🏳️‍🌈	rainbow flag
🏳️‍⚧️	transgender flag
🏴‍☠️	pirate flag
🇦🇨	flag Ascension Island
🇦🇩	flag Andorra
🇦🇪	flag United Arab Emirates
🇦🇫	flag Afghanistan
🇦🇬	flag Antigua & Barbuda
🇦🇮	flag Anguilla
🇦🇱	flag Albania
🇦🇲	flag Armenia
🇦🇴	flag Angola
🇦🇶	flag Antarctica
🇦🇷	flag Argentina
🇦🇸	flag American Samoa
🇦🇹	flag Austria
🇦🇺	flag Australia
🇦🇼	flag Aruba
🇦🇽	flag Åland Islands
🇦🇿	flag Azerbaijan
🇧🇦	flag Bosnia & Herzegovina
🇧🇧	flag Barbados
🇧🇩	flag Bangladesh
🇧🇪	flag Belgium
🇧🇫	flag Burkina Faso
🇧🇬	flag Bulgaria
🇧🇭	flag Bahrain
🇧🇮	flag Burundi
🇧🇯	flag Benin
🇧🇱	flag St. Barthélemy
🇧🇲	flag Bermuda
🇧🇳	flag Brunei
🇧🇴	flag Bolivia
🇧🇶	flag Caribbean Netherlands
🇧🇷	flag Brazil
🇧🇸	flag Bahamas
🇧🇹	flag Bhutan
🇧🇻	flag Bouvet Island
🇧🇼	flag Botswana
🇧🇾	flag Belarus
🇧🇿	flag Belize
🇨🇦	flag Canada
🇨🇨	flag Cocos (Keeling) Islands
🇨🇩	flag Congo - Kinshasa
🇨🇫	flag Central African Republic
🇨🇬	flag Congo - Brazzaville
🇨🇭	flag Switzerland
🇨🇮	flag Côte d’Ivoire
🇨🇰	flag Cook Islands
🇨🇱	flag Chile
🇨🇲	flag Cameroon
🇨🇳	flag China
🇨🇴	flag Colombia
🇨🇵	flag Clipperton Island
🇨🇷	flag Costa Rica
🇨🇺	flag Cuba
🇨🇻	flag Cape Verde
🇨🇼	flag Curaçao
🇨🇽	flag Christmas Island
🇨🇾	flag Cyprus
🇨🇿	flag Czechia
🇩🇪	flag Germany
🇩🇬	flag Diego Garcia
🇩🇯	flag Djibouti
🇩🇰	flag Denmark
🇩🇲	flag Dominica
🇩🇴	flag Dominican Republic
🇩🇿	flag Algeria
🇪🇦	flag Ceuta & Melilla
🇪🇨	flag Ecuador
🇪🇪	flag Estonia
🇪🇬	flag Egypt
🇪🇭	flag Western Sahara
🇪🇷	flag Eritrea
🇪🇸	flag Spain
🇪🇹	flag Ethiopia
🇪🇺	flag European Union
🇫🇮	flag Finland
🇫🇯	flag Fiji
🇫🇰	flag Falkland Islands
🇫🇲	flag Micronesia
🇫🇴	flag Faroe Islands
🇫🇷	flag France
🇬🇦	flag Gabon
🇬🇧	flag United Kingdom
🇬🇩	flag Grenada
🇬🇪	flag Georgia
🇬🇫	flag French Guiana
🇬🇬	flag Guernsey
🇬🇭	flag Ghana
🇬🇮	flag Gibraltar
🇬🇱	flag Greenland
🇬🇲	flag Gambia
🇬🇳	flag Guinea
🇬🇵	flag Guadeloupe
🇬🇶	flag Equatorial Guinea
🇬🇷	flag Greece
🇬🇸	flag South Georgia & South Sandwich Islands
🇬🇹	flag Guatemala
🇬🇺	flag Guam
🇬🇼	flag Guinea-Bissau
🇬🇾	flag Guyana
🇭🇰	flag Hong Kong SAR China
🇭🇲	flag Heard & McDonald Islands
🇭🇳	flag Honduras
🇭🇷	flag Croatia
🇭🇹	flag Haiti
🇭🇺	flag Hungary
🇮🇨	flag Canary Islands
🇮🇩	flag Indonesia
🇮🇪	flag Ireland
🇮🇱	flag Israel
🇮🇲	flag Isle of Man
🇮🇳	flag India
🇮🇴	flag British Indian Ocean Territory
🇮🇶	flag Iraq
🇮🇷	flag Iran
🇮🇸	flag Iceland
🇮🇹	flag Italy
🇯🇪	flag Jersey
🇯🇲	flag Jamaica
🇯🇴	flag Jordan
🇯🇵	flag Japan
🇰🇪	flag Kenya
🇰🇬	flag Kyrgyzstan
🇰🇭	flag Cambodia
🇰🇮	flag Kiribati
🇰🇲	flag Comoros
🇰🇳	flag St. Kitts & Nevis
🇰🇵	flag North Korea
🇰🇷	flag South Korea
🇰🇼	flag Kuwait
🇰🇾	flag Cayman Islands
🇰🇿	flag Kazakhstan
🇱🇦	flag Laos
🇱🇧	flag Lebanon
🇱🇨	flag St. Lucia
🇱🇮	flag Liechtenstein
🇱🇰	flag Sri Lanka
🇱🇷	flag Liberia
🇱🇸	flag Lesotho
🇱🇹	flag Lithuania
🇱🇺	flag Luxembourg
🇱🇻	flag Latvia
🇱🇾	flag Libya
🇲🇦	flag Morocco
🇲🇨	flag Monaco
🇲🇩	flag Moldova
🇲🇪	flag Montenegro
🇲🇫	flag St. Martin
🇲🇬	flag Madagascar
🇲🇭	flag Marshall Islands
🇲🇰	flag North Macedonia
🇲🇱	flag Mali
🇲🇲	flag Myanmar (Burma)
🇲🇳	flag Mongolia
🇲🇴	flag Macao SAR China
🇲🇵	flag Northern Mariana Islands
🇲🇶	flag Martinique
🇲🇷	flag Mauritania
🇲🇸	flag Montserrat
🇲🇹	flag Malta
🇲🇺	flag Mauritius
🇲🇻	flag Maldives
🇲🇼	flag Malawi
🇲🇽	flag Mexico
🇲🇾	flag Malaysia
🇲🇿	flag Mozambique
🇳🇦	flag Namibia
🇳🇨	flag New Caledonia
🇳🇪	flag Niger
🇳🇫	flag Norfolk Island
🇳🇬	flag Nigeria
🇳🇮	flag Nicaragua
🇳🇱	flag Netherlands
🇳🇴	flag Norway
🇳🇵	flag Nepal
🇳🇷	flag Nauru
🇳🇺	flag Niue
🇳🇿	flag New Zealand
🇴🇲	flag Oman
🇵🇦	flag Panama
🇵🇪	flag Peru
🇵🇫	flag French Polynesia
🇵🇬	flag Papua New Guinea
🇵🇭	flag Philippines
🇵🇰	flag Pakistan
🇵🇱	flag Poland
🇵🇲	flag St. Pierre & Miquelon
🇵🇳	flag Pitcairn Islands
🇵🇷	flag Puerto Rico
🇵🇸	flag Palestinian Territories
🇵🇹	flag Portugal
🇵🇼	flag Palau
🇵🇾	flag Paraguay
🇶🇦	flag Qatar
🇷🇪	flag Réunion
🇷🇴	flag Romania
🇷🇸	flag Serbia
🇷🇺	flag Russia
🇷🇼	flag Rwanda
🇸🇦	flag Saudi Arabia
🇸🇧	flag Solomon Islands
🇸🇨	flag Seychelles
🇸🇩	flag Sudan
🇸🇪	flag Sweden
🇸🇬	flag Singapore
🇸🇭	flag St. Helena
🇸🇮	flag Slovenia
🇸🇯	flag Svalbard & Jan Mayen
🇸🇰	flag Slovakia
🇸🇱	flag Sierra Leone
🇸🇲	flag San Marino
🇸🇳	flag Senegal
🇸🇴	flag Somalia
🇸🇷	flag Suriname
🇸🇸	flag South Sudan
🇸🇹	flag São Tomé & Príncipe
🇸🇻	flag El Salvador
🇸🇽	flag Sint Maarten
🇸🇾	flag Syria
🇸🇿	flag Eswatini
🇹🇦	flag Tristan da Cunha
🇹🇨	flag Turks & Caicos Islands
🇹🇩	flag Chad
🇹🇫	flag French Southern Territories
🇹🇬	flag Togo
🇹🇭	flag Thailand
🇹🇯	flag Tajikistan
🇹🇰	flag Tokelau
🇹🇱	flag Timor-Leste
🇹🇲	flag Turkmenistan
🇹🇳	flag Tunisia
🇹🇴	flag Tonga
🇹🇷	flag Türkiye
🇹🇹	flag Trinidad & Tobago
🇹🇻	flag Tuvalu
🇹🇼	flag Taiwan
🇹🇿	flag Tanzania
🇺🇦	flag Ukraine
🇺🇬	flag Uganda
🇺🇲	flag U.S. Outlying Islands
🇺🇳	flag United Nations
🇺🇸	flag United States
🇺🇾	flag Uruguay
🇺🇿	flag Uzbekistan
🇻🇦	flag Vatican City
🇻🇨	flag St. Vincent & Grenadines
🇻🇪	flag Venezuela
🇻🇬	flag British Virgin Islands
🇻🇮	flag U.S. Virgin Islands
🇻🇳	flag Vietnam
🇻🇺	flag Vanuatu
🇼🇫	flag Wallis & Futuna
🇼🇸	flag Samoa
🇽🇰	flag Kosovo
🇾🇪	flag Yemen
🇾🇹	flag Mayotte
🇿🇦	flag South Africa
🇿🇲	flag Zambia
🇿🇼	flag Zimbabwe
🏴󠁧󠁢󠁥󠁮󠁧󠁿	flag England
🏴󠁧󠁢󠁳󠁣󠁴󠁿	flag Scotland
🏴󠁧󠁢󠁷󠁬󠁳󠁿	flag Wales`

function svg(name){
  const ns='http://www.w3.org/2000/svg', node=document.createElementNS(ns,'svg'), path=document.createElementNS(ns,'path')
  node.setAttribute('viewBox','0 0 24 24'); node.setAttribute('aria-hidden','true'); node.setAttribute('class','icon')
  path.setAttribute('d',PATHS[name]); node.append(path)
  return node
}
const make=(tag,cls,text)=>{
  const node=document.createElement(tag)
  if(cls) node.className=cls
  if(text) node.textContent=text
  return node
}
const fold=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[’'"“”.,:!()]/g,'')
function words(s){
  const out=new Set()
  for(const w of fold(s).split(/[\s_]+/)) if(w){ out.add(w); for(const part of w.split('-')) if(part) out.add(part) }
  return [...out]
}
const utf8=s=>new TextEncoder().encode(s).length

let table, byGlyph
function load(){
  if(table) return table
  // A sequence the font cannot join renders as two or more glyphs: hide it.
  let wide=()=>false
  try {
    const ctx=document.createElement('canvas').getContext('2d')
    ctx.font="32px 'Segoe UI Emoji','Apple Color Emoji','Noto Color Emoji',sans-serif"
    const one=ctx.measureText('\u{1F600}').width
    if(one>0) wide=e=>[...e].length>1 && ctx.measureText(e).width>one*1.5
  } catch { /* no canvas: show everything */ }
  table=[]; byGlyph=new Map()
  for(const block of TABLE.split('\n\n')){
    const [section,...rows]=block.split('\n')
    for(const row of rows){
      const [glyph,name]=row.split('\t')
      if(wide(glyph)) continue
      const entry={glyph,name,section,index:table.length,folded:fold(name),words:words(name+' '+(ALIASES[name]||''))}
      table.push(entry); byGlyph.set(glyph,entry)
    }
  }
  return table
}

// Recently used: bounded, validated, and kept in memory when storage is unavailable.
let recent=[]
function readRecent(){
  try {
    const stored=JSON.parse(window.localStorage.getItem(RECENT_STORE)||'[]')
    if(Array.isArray(stored)) recent=[...new Set(stored)].filter(g=>typeof g==='string' && byGlyph.has(g)).slice(0,RECENT_MAX)
  } catch { /* storage blocked or corrupt: keep this session's list */ }
}
function remember(glyph){
  recent=[glyph,...recent.filter(g=>g!==glyph)].slice(0,RECENT_MAX)
  try { window.localStorage.setItem(RECENT_STORE,JSON.stringify(recent)) } catch { /* memory only */ }
}

function search(query){
  const terms=words(query)
  if(!terms.length) return []
  const whole=fold(query).trim().replace(/[\s_]+/g,' ')
  const hits=[]
  for(const entry of table){
    if(!terms.every(t=>entry.words.some(w=>w.startsWith(t)))) continue
    const rank=entry.folded===whole?0:entry.folded.startsWith(whole)?1:entry.words[0].startsWith(terms[0])?2:3
    hits.push([rank,entry.index,entry])
  }
  return hits.sort((a,b)=>a[0]-b[0]||a[1]-b[1]).slice(0,RESULTS_MAX).map(h=>h[2])
}

export function mountEmoji(composer,text,messages){
  const pane=composer.parentElement
  const toggle=make('button','emojiToggle')
  toggle.type='button'; toggle.id='emojiToggle'
  toggle.title='Emoji (Ctrl+E)'
  toggle.setAttribute('aria-label','Emoji')
  toggle.setAttribute('aria-haspopup','dialog')
  toggle.setAttribute('aria-expanded','false')
  toggle.setAttribute('aria-controls','emojiPicker')
  toggle.setAttribute('aria-keyshortcuts','Control+E')
  toggle.append(svg('smile'))
  // After Send: the app addresses Send as the composer's first button.
  composer.append(toggle)
  const picker=make('div','emojiPicker')
  picker.id='emojiPicker'; picker.hidden=true
  picker.setAttribute('role','dialog'); picker.setAttribute('aria-label','Emoji picker')
  pane.append(picker)
  const live=make('div','emojiLive'); live.setAttribute('role','status')
  document.body.append(live)

  let built=false, field, list, rail, footerName, footerGlyph, status, results, resultsGrid, resultsTitle, recentSection, recentGrid
  let active=null, saved=null, resizer=null, railFrame=0
  const sections=new Map(), railButtons=new Map()
  const option=(entry,id)=>{
    const node=make('span','emojiOption',entry.glyph)
    node.id=id; node.dataset.i=entry.index
    node.setAttribute('role','option'); node.setAttribute('aria-selected','false'); node.setAttribute('aria-label',entry.name)
    return node
  }
  function build(){
    if(built) return
    built=true
    load()
    field=make('input'); field.id='emojiSearch'
    Object.assign(field,{type:'text',placeholder:'Find the perfect emoji',autocomplete:'off',spellcheck:false,maxLength:40})
    for(const [k,v] of Object.entries({role:'combobox','aria-label':'Search emoji','aria-expanded':'true','aria-controls':'emojiList','aria-autocomplete':'list'})) field.setAttribute(k,v)
    const head=make('div','emojiSearch'); head.append(field)
    // Not a <nav>: the shell styles and hides every nav in call layouts.
    rail=make('div','emojiRail')
    rail.setAttribute('role','toolbar'); rail.setAttribute('aria-orientation','vertical'); rail.setAttribute('aria-label','Emoji categories')
    list=make('div','emojiScroll'); list.id='emojiList'; list.tabIndex=-1
    list.setAttribute('role','listbox'); list.setAttribute('aria-label','Emoji')
    const section=(key,title)=>{
      const group=make('div','emojiSection'), heading=make('h3','',title), grid=make('div','emojiGrid')
      heading.id='emojiHead-'+key; group.dataset.section=key
      group.setAttribute('role','group'); group.setAttribute('aria-labelledby',heading.id)
      group.append(heading,grid); list.append(group)
      return [group,grid,heading]
    }
    ;[results,resultsGrid,resultsTitle]=section('results','Search results')
    results.hidden=true
    for(const [key,title,glyph] of SECTIONS){
      const [group,grid]=section(key,title)
      sections.set(key,group)
      if(key==='recent') { recentSection=group; recentGrid=grid }
      else for(const entry of table) if(entry.section===key) grid.append(option(entry,'emoji-'+entry.index))
      const jump=make('button','emojiCat')
      jump.type='button'; jump.dataset.section=key; jump.title=title; jump.tabIndex=-1
      jump.setAttribute('aria-label',title)
      jump.append(make('span','',glyph)); jump.firstChild.setAttribute('aria-hidden','true')
      jump.onclick=()=>goTo(key)
      rail.append(jump); railButtons.set(key,jump)
    }
    const body=make('div','emojiBody'); body.append(rail,list)
    const foot=make('div','emojiFooter')
    footerGlyph=make('span','emojiPreview'); footerGlyph.setAttribute('aria-hidden','true')
    footerName=make('span','emojiName')
    status=make('span','emojiStatus'); status.setAttribute('role','status')
    foot.append(footerGlyph,footerName,status)
    picker.append(head,body,foot)
    field.addEventListener('input',()=>{ filter(field.value); say('') })
    list.addEventListener('mousedown',e=>{ if(e.target.closest('.emojiOption')) e.preventDefault() })
    list.addEventListener('pointermove',e=>{
      const node=e.target.closest?.('.emojiOption')
      if(node && (e.movementX || e.movementY)) setActive(node,false)
    })
    list.addEventListener('click',e=>{
      const node=e.target.closest('.emojiOption')
      if(node) pick(table[node.dataset.i],e.shiftKey)
    })
    list.addEventListener('scroll',()=>{ if(!railFrame) railFrame=requestAnimationFrame(markRail) },{passive:true})
    picker.addEventListener('keydown',onKey)
    picker.addEventListener('focusout',()=>setTimeout(()=>{
      const focus=document.activeElement
      if(!picker.hidden && document.hasFocus() && !picker.contains(focus) && focus!==toggle) close(false)
    }))
  }
  const visible=()=>[...list.querySelectorAll('.emojiSection:not([hidden]) .emojiOption')]
  function setActive(node,reveal=true){
    if(active===node) { if(reveal) node?.scrollIntoView({block:'nearest'}); return }
    active?.setAttribute('aria-selected','false')
    active=node
    if(!node){
      field.removeAttribute('aria-activedescendant'); footerGlyph.textContent=footerName.textContent=''
      return
    }
    node.setAttribute('aria-selected','true')
    field.setAttribute('aria-activedescendant',node.id)
    const entry=table[node.dataset.i]
    footerGlyph.textContent=entry.glyph
    footerName.textContent=':'+entry.name.replace(/\s+/g,'_')+':'
    if(reveal) node.scrollIntoView({block:'nearest'})
  }
  function renderRecent(){
    recentGrid.replaceChildren(...recent.map((g,k)=>option(byGlyph.get(g),'emoji-r'+k)))
    recentSection.hidden=!recent.length || !!field.value.trim()
    railButtons.get('recent').hidden=!recent.length
  }
  function filter(query){
    const searching=!!query.trim()
    for(const group of sections.values()) group.hidden=searching
    if(!searching) recentSection.hidden=!recent.length
    results.hidden=!searching
    if(searching){
      const hits=search(query)
      resultsGrid.replaceChildren(...hits.map((entry,k)=>option(entry,'emoji-s'+k)))
      resultsTitle.textContent=hits.length?'Search results':`No emoji match “${query.trim()}”`
      list.setAttribute('aria-label',hits.length?`${hits.length} emoji found`:'No emoji found')
    } else list.setAttribute('aria-label','Emoji')
    list.scrollTop=0
    setActive(visible()[0]||null,false)
    markRail()
  }
  // Rows are geometric, so Up/Down keep the column across section boundaries.
  function move(dx,dy){
    const all=visible()
    if(!all.length) return
    const i=all.indexOf(active)
    if(i<0) return setActive(all[0])
    if(dx) return setActive(all[Math.max(0,Math.min(all.length-1,i+dx))])
    const box=node=>node.getBoundingClientRect(), here=box(active), x=here.left
    let j=i
    while(j>=0 && j<all.length && Math.abs(box(all[j]).top-here.top)<2) j+=dy
    if(j<0 || j>=all.length) return
    const row=box(all[j]).top
    let best=all[j]
    for(;j>=0 && j<all.length && Math.abs(box(all[j]).top-row)<2;j+=dy)
      if(Math.abs(box(all[j]).left-x)<Math.abs(box(best).left-x)) best=all[j]
    setActive(best)
  }
  function goTo(key){
    if(field.value){ field.value=''; filter('') }
    const group=sections.get(key)
    if(group.hidden) return
    list.scrollTop+=group.getBoundingClientRect().top-list.getBoundingClientRect().top
    setActive(group.querySelector('.emojiOption'),false)
    markRail(); field.focus({preventScroll:true})
  }
  function markRail(){
    railFrame=0
    if(!built) return
    let current=null
    if(results.hidden){
      const top=list.getBoundingClientRect().top+8
      for(const [key,group] of sections) if(!group.hidden && group.getBoundingClientRect().top<=top) current=key
      current??=[...sections].find(([,g])=>!g.hidden)?.[0]
    }
    for(const [key,node] of railButtons){
      node.tabIndex=key===current || (!current && key==='people')?0:-1
      if(key===current) node.setAttribute('aria-current','true'); else node.removeAttribute('aria-current')
    }
  }
  function say(message){
    status.textContent=message
    footerName.hidden=!!message
  }
  function place(){
    const c=composer.getBoundingClientRect(), p=pane.getBoundingClientRect(), log=messages.getBoundingClientRect()
    const left=Math.max(p.left,0)+8, right=Math.min(p.right,innerWidth)-8
    const width=Math.max(0,Math.min(420,right-left))
    const bottom=Math.min(c.top,innerHeight)-8, top=Math.max(log.top,p.top,0)+8
    const height=Math.max(Math.min(440,bottom-top),Math.min(240,bottom-8))
    const x=Math.max(left,Math.min(c.right,right)-width)
    for(const [k,v] of Object.entries({left:x,top:bottom-height,width,height})) picker.style.setProperty(k,Math.round(v)+'px')
  }
  function open(){
    if(text.disabled || composer.hidden || pane.hidden) return
    build()
    readRecent()
    saved={start:text.selectionStart,end:text.selectionEnd,direction:text.selectionDirection,value:text.value}
    field.value=''
    picker.hidden=false
    toggle.setAttribute('aria-expanded','true')
    renderRecent(); filter(''); say('')
    place()
    resizer=new ResizeObserver(place); resizer.observe(composer); resizer.observe(pane)
    addEventListener('resize',place)
    document.addEventListener('pointerdown',outside,true)
    field.focus({preventScroll:true})
  }
  function close(restore){
    if(picker.hidden) return
    picker.hidden=true
    toggle.setAttribute('aria-expanded','false')
    resizer?.disconnect(); resizer=null
    removeEventListener('resize',place)
    document.removeEventListener('pointerdown',outside,true)
    if(!restore || text.disabled || composer.hidden) return
    text.focus({preventScroll:true})
    if(saved && saved.value===text.value) text.setSelectionRange(saved.start,saved.end,saved.direction)
  }
  function outside(e){ if(!picker.contains(e.target) && !toggle.contains(e.target)) close(false) }
  function pick(entry,keepOpen){
    if(!entry || text.disabled || composer.hidden) return close(false)
    const value=text.value
    const {start,end}=saved && saved.value===value ? saved : {start:text.selectionStart,end:text.selectionEnd}
    const next=value.slice(0,start)+entry.glyph+value.slice(end)
    if((text.maxLength>0 && next.length>text.maxLength) || utf8(next)>BYTES)
      return say('No room: messages are limited to 1,024 bytes.')
    remember(entry.glyph)
    if(keepOpen){
      text.setRangeText(entry.glyph,start,end,'end')
      text.dispatchEvent(new Event('input',{bubbles:true}))
      saved={start:start+entry.glyph.length,end:start+entry.glyph.length,direction:'none',value:text.value}
      const current=active?.id
      renderRecent()
      if(current && !document.getElementById(current)) setActive(visible()[0]||null,false)
      return say('Added '+entry.name)
    }
    close(false)
    text.focus({preventScroll:true})
    text.setSelectionRange(start,end)
    // insertText keeps native undo; fall back if the editor refused it.
    let inserted=false
    try { inserted=document.execCommand('insertText',false,entry.glyph) } catch { /* unsupported */ }
    if(!inserted || text.value!==next){
      text.value=value
      text.setRangeText(entry.glyph,start,end,'end')
      text.dispatchEvent(new Event('input',{bubbles:true}))
    }
  }
  function onKey(e){
    if(e.isComposing) return
    const inRail=e.target.closest?.('.emojiRail')
    if(e.key==='Escape' || (e.ctrlKey && e.code==='KeyE')){
      e.preventDefault(); e.stopPropagation()
      return close(true)
    }
    if(e.key==='Tab'){
      // Two stops, search and the current category; Escape leaves.
      e.preventDefault()
      return inRail ? field.focus() : rail.querySelector('.emojiCat[tabindex="0"]:not([hidden])')?.focus()
    }
    if(inRail){
      if(e.key!=='ArrowUp' && e.key!=='ArrowDown') return
      e.preventDefault()
      const buttons=[...rail.querySelectorAll('.emojiCat:not([hidden])')], k=buttons.indexOf(e.target)
      const next=buttons[(k+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]
      for(const b of buttons) b.tabIndex=b===next?0:-1
      return next.focus()
    }
    const step={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key]
    if(step && !e.altKey && !e.ctrlKey && !e.metaKey){ e.preventDefault(); return move(...step) }
    if(e.key==='Enter'){
      e.preventDefault()
      if(e.repeat) return
      if(active) pick(table[active.dataset.i],e.shiftKey)
      else say('No emoji selected')
    }
  }
  toggle.onclick=()=>picker.hidden?open():close(true)
  toggle.addEventListener('keydown',e=>{ if(e.key==='Escape' && !picker.hidden){ e.preventDefault(); e.stopPropagation(); close(true) } })
  text.addEventListener('keydown',e=>{
    if(e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && e.code==='KeyE' && !e.isComposing){ e.preventDefault(); open() }
  })
  // Follow the composer: disabled, hidden or moved destinations close the picker.
  const shell=pane.closest('main')||pane
  const sync=()=>{
    toggle.disabled=text.disabled
    if(text.disabled || composer.hidden || pane.hidden || shell.hidden) close(false)
  }
  const watch=new MutationObserver(sync)
  watch.observe(text,{attributes:true,attributeFilter:['disabled']})
  for(const node of new Set([composer,pane,shell])) watch.observe(node,{attributes:true,attributeFilter:['hidden']})
  sync()

  // Code blocks: a Copy button with no text node, so selecting and copying the
  // message still yields exactly the original markdown.
  const decorate=root=>{
    for(const block of root.querySelectorAll('.richBlock')){
      if(block.querySelector(':scope>.codeCopy')) continue
      const code=block.querySelector(':scope>.richFence'), copy=make('button','codeCopy')
      if(!code) continue
      copy.type='button'; copy.title='Copy code'; copy.setAttribute('aria-label','Copy code')
      copy.append(svg('copy'))
      copy.onclick=()=>copyCode(code.textContent,copy)
      block.append(copy)
    }
  }
  new MutationObserver(changes=>{
    for(const change of changes) for(const node of change.addedNodes) if(node.nodeType===1) decorate(node)
  }).observe(messages,{childList:true})
  decorate(messages)
  function copyCode(value,button){
    let done=false
    const put=e=>{ e.clipboardData.setData('text/plain',value); e.preventDefault(); e.stopImmediatePropagation(); done=true }
    document.addEventListener('copy',put,true)
    try { document.execCommand('copy') } catch { /* fall through */ }
    document.removeEventListener('copy',put,true)
    if(done) return copied(button,true)
    if(!navigator.clipboard) return copied(button,false)
    navigator.clipboard.writeText(value).then(()=>copied(button,true),()=>copied(button,false))
  }
  function copied(button,ok){
    clearTimeout(button.reset)
    button.dataset.state=ok?'copied':'failed'
    button.replaceChildren(svg(ok?'done':'copy'))
    const label=ok?'Copied':'Copy failed. Select the code and press Ctrl+C.'
    button.title=label; button.setAttribute('aria-label',label)
    live.textContent=ok?'Code copied':label
    button.reset=setTimeout(()=>{
      delete button.dataset.state
      button.replaceChildren(svg('copy'))
      button.title='Copy code'; button.setAttribute('aria-label','Copy code')
      if(live.textContent===(ok?'Code copied':label)) live.textContent=''
    },1600)
  }
}

// Pins (ui/pins.js): the same offline table. knownEmoji(g) is true only for
// a glyph this picker offers (pins from other people are checked with it);
// findEmoji(q) searches like the picker; recentEmoji() is its recent list.
export function knownEmoji(glyph){ load(); return typeof glyph==='string' && byGlyph.has(glyph) }
export function findEmoji(query,max=48){ load(); return search(query).slice(0,max).map(e=>({glyph:e.glyph,name:e.name})) }
export function recentEmoji(){ load(); readRecent(); return recent.slice() }
export function emojiName(glyph){ load(); return byGlyph.get(glyph)?.name ?? '' }
// The whole offline catalog in picker order, with section names (pins' icon picker).
export function emojiCatalog(){ load(); const names=Object.fromEntries(SECTIONS.map(([id,name])=>[id,name])); return table.map(e=>({glyph:e.glyph,name:e.name,section:names[e.section] ?? e.section})) }
