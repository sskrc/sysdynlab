/**
 * Small example models (Vensim .mdl text) offered as templates by the web app.
 * Files with the same content live in packages/mdl/samples/ (checked by a test).
 */
export interface SampleModel {
  id: string;
  name: { en: string; ja: string };
  description: { en: string; ja: string };
  mdl: string;
}

const CONTROL_TAIL = (initial: number, final: number) => String.raw`///---\\\
:L<%^E!@
1:Current.vdf
9:Current
15:0,0,0,0,0,0
19:100,0
27:2,
34:0,
4:Time
35:Date
36:YYYY-MM-DD
37:2000
38:1
39:1
40:2
41:0
42:1
24:${initial}
25:${final}
26:${final}
`;

const TEACUP = String.raw`{UTF-8}
Characteristic Time=
	10
	~	Minute [1,30,1]
	~	How long it takes the tea to cool about 63% (1/e) of the way to room \
		temperature.
	|

Heat Loss to Room=
	(Teacup Temperature - Room Temperature) / Characteristic Time
	~	Degrees Fahrenheit/Minute
	~	Rate at which heat flows from the cup into the room.
	|

Room Temperature=
	70
	~	Degrees Fahrenheit [0,120,1]
	~	Temperature of the surrounding room.
	|

Teacup Temperature= INTEG (
	-Heat Loss to Room,
		180)
	~	Degrees Fahrenheit [32,212]
	~	Temperature of the tea in the cup.
	|

********************************************************
	.Control
********************************************************~
		Simulation Control Parameters
	|

FINAL TIME  = 30
	~	Minute
	~	The final time for the simulation.
	|

INITIAL TIME  = 0
	~	Minute
	~	The initial time for the simulation.
	|

SAVEPER  =
        TIME STEP
	~	Minute [0,?]
	~	The frequency with which output is stored.
	|

TIME STEP  = 0.125
	~	Minute [0,?]
	~	The time step for the simulation.
	|

\\\---/// Sketch information - do not modify anything except names
V300  Do not put anything below this section - it will be ignored
*Teacup
$192-192-192,0,Times New Roman|12||0-0-0|0-0-0|0-0-255|-1--1--1|-1--1--1|96,96,100,0
10,1,Teacup Temperature,300,220,40,20,3,3,0,0,0,0,0,0
12,2,48,540,220,10,8,0,3,0,0,-1,0,0,0
1,3,5,2,4,0,0,22,0,0,0,-1--1--1,,1|(485,220)|
1,4,5,1,100,0,0,22,0,0,0,-1--1--1,,1|(385,220)|
11,5,48,430,220,6,8,34,3,0,0,1,0,0,0
10,6,Heat Loss to Room,430,237,49,8,40,3,0,0,-1,0,0,0
10,7,Room Temperature,540,310,49,8,8,3,0,0,0,0,0,0
10,8,Characteristic Time,430,130,49,8,8,3,0,0,0,0,0,0
1,9,8,5,0,0,45,0,2,64,0,-1--1--1,|12||0-0-0,1|(430,175)|
1,10,1,6,1,0,43,0,2,64,0,-1--1--1,|12||0-0-0,1|(355,295)|
1,11,7,6,1,0,45,0,2,64,0,-1--1--1,|12||0-0-0,1|(480,295)|
12,12,0,365,265,15,15,5,7,0,0,-1,0,0,0
B1
${CONTROL_TAIL(0, 30)}`;

const POPULATION = String.raw`{UTF-8}
average lifetime=
	70
	~	Year [10,120,1]
	~	Average life expectancy of the population.
	|

birth rate normal=
	0.04
	~	1/Year [0,0.1,0.005]
	~	Fraction of the population born per year when there is no crowding.
	|

births=
	Population * birth rate normal * effect of crowding on births
	~	Person/Year
	~	Number of people born per year.
	|

carrying capacity=
	10000
	~	Person [1000,50000,500]
	~	Population the environment supports comfortably.
	|

crowding=
	Population / carrying capacity
	~	Dmnl
	~	Ratio of the population to the carrying capacity.
	|

deaths=
	Population / average lifetime
	~	Person/Year
	~	Number of people who die per year.
	|

effect of crowding on births= WITH LOOKUP (
	crowding,
		([(0,0)-(2,2)],(0,1.6),(0.25,1.5),(0.5,1.3),(0.75,1.1),(1,0.875),(1.25,0.6),\
		(1.5,0.35),(1.75,0.15),(2,0.05)) )
	~	Dmnl
	~	Crowding reduces the birth rate (graphical function).
	|

Population= INTEG (
	births - deaths,
		1000)
	~	Person
	~	Number of people.
	|

********************************************************
	.Control
********************************************************~
		Simulation Control Parameters
	|

FINAL TIME  = 200
	~	Year
	~	The final time for the simulation.
	|

INITIAL TIME  = 0
	~	Year
	~	The initial time for the simulation.
	|

SAVEPER  = 1
	~	Year [0,?]
	~	The frequency with which output is stored.
	|

TIME STEP  = 0.25
	~	Year [0,?]
	~	The time step for the simulation.
	|

\\\---/// Sketch information - do not modify anything except names
V300  Do not put anything below this section - it will be ignored
*Population
$192-192-192,0,Times New Roman|12||0-0-0|0-0-0|0-0-255|-1--1--1|-1--1--1|96,96,100,0
10,1,Population,420,240,40,20,3,3,0,0,0,0,0,0
12,2,48,200,240,10,8,0,3,0,0,-1,0,0,0
1,3,5,1,4,0,0,22,0,0,0,-1--1--1,,1|(345,240)|
1,4,5,2,100,0,0,22,0,0,0,-1--1--1,,1|(250,240)|
11,5,48,300,240,6,8,34,3,0,0,1,0,0,0
10,6,births,300,257,15,8,40,3,0,0,-1,0,0,0
12,7,48,640,240,10,8,0,3,0,0,-1,0,0,0
1,8,10,7,4,0,0,22,0,0,0,-1--1--1,,1|(590,240)|
1,9,10,1,100,0,0,22,0,0,0,-1--1--1,,1|(500,240)|
11,10,48,540,240,6,8,34,3,0,0,1,0,0,0
10,11,deaths,540,257,17,8,40,3,0,0,-1,0,0,0
10,12,birth rate normal,250,340,44,8,8,3,0,0,0,0,0,0
10,13,average lifetime,600,340,41,8,8,3,0,0,0,0,0,0
10,14,carrying capacity,560,110,45,8,8,3,0,0,0,0,0,0
10,15,crowding,420,120,23,8,8,3,0,0,0,0,0,0
10,16,effect of crowding on births,240,140,48,15,8,3,0,0,0,0,0,0
1,17,12,5,0,0,43,0,2,64,0,-1--1--1,|12||0-0-0,1|(275,290)|
1,18,1,5,1,0,43,0,2,64,0,-1--1--1,|12||0-0-0,1|(350,300)|
1,19,1,10,1,0,43,0,2,64,0,-1--1--1,|12||0-0-0,1|(490,300)|
1,20,13,10,0,0,45,0,2,64,0,-1--1--1,|12||0-0-0,1|(570,290)|
1,21,14,15,0,0,45,0,2,64,0,-1--1--1,|12||0-0-0,1|(490,115)|
1,22,1,15,0,0,43,0,2,64,0,-1--1--1,|12||0-0-0,1|(420,180)|
1,23,15,16,0,0,45,0,2,64,0,-1--1--1,|12||0-0-0,1|(330,130)|
1,24,16,5,0,0,43,0,2,64,0,-1--1--1,|12||0-0-0,1|(270,190)|
12,25,0,360,280,15,15,5,7,0,0,-1,0,0,0
R1
12,26,0,480,280,15,15,5,7,0,0,-1,0,0,0
B1
12,27,0,340,190,15,15,5,7,0,0,-1,0,0,0
B2
${CONTROL_TAIL(0, 200)}`;

const SIR_JA = String.raw`{UTF-8}
感受性人口= INTEG (
	-感染,
		総人口 - 初期感染者数)
	~	人
	~	まだ感染していない人の数。
	|

感染者= INTEG (
	感染 - 回復,
		初期感染者数)
	~	人
	~	現在感染している人の数。
	|

回復者= INTEG (
	回復,
		0)
	~	人
	~	回復して免疫を得た人の数。
	|

感染=
	接触率 * 感染確率 * 感受性人口 * 感染者 / 総人口
	~	人/日
	~	1日あたりの新規感染者数。
	|

回復=
	感染者 / 罹病期間
	~	人/日
	~	1日あたりの回復者数。
	|

総人口=
	10000
	~	人 [1000,100000,1000]
	~	対象地域の人口。
	|

初期感染者数=
	10
	~	人 [1,100,1]
	~	シミュレーション開始時の感染者数。
	|

接触率=
	6
	~	1/日 [0,20,0.5]
	~	1人が1日に接触する人数。
	|

感染確率=
	0.05
	~	Dmnl [0,1,0.01]
	~	感染者との1回の接触で感染する確率。
	|

罹病期間=
	5
	~	日 [1,30,0.5]
	~	感染してから回復するまでの平均日数。
	|

********************************************************
	.Control
********************************************************~
		Simulation Control Parameters
	|

FINAL TIME  = 100
	~	日
	~	The final time for the simulation.
	|

INITIAL TIME  = 0
	~	日
	~	The initial time for the simulation.
	|

SAVEPER  = 1
	~	日 [0,?]
	~	The frequency with which output is stored.
	|

TIME STEP  = 0.125
	~	日 [0,?]
	~	The time step for the simulation.
	|

\\\---/// Sketch information - do not modify anything except names
V300  Do not put anything below this section - it will be ignored
*SIRモデル
$192-192-192,0,Times New Roman|12||0-0-0|0-0-0|0-0-255|-1--1--1|-1--1--1|96,96,100,0
10,1,感受性人口,200,250,40,20,3,3,0,0,0,0,0,0
10,2,感染者,420,250,40,20,3,3,0,0,0,0,0,0
10,3,回復者,640,250,40,20,3,3,0,0,0,0,0,0
1,4,6,2,4,0,0,22,0,0,0,-1--1--1,,1|(350,250)|
1,5,6,1,100,0,0,22,0,0,0,-1--1--1,,1|(270,250)|
11,6,48,310,250,6,8,34,3,0,0,1,0,0,0
10,7,感染,310,267,15,8,40,3,0,0,-1,0,0,0
1,8,10,3,4,0,0,22,0,0,0,-1--1--1,,1|(570,250)|
1,9,10,2,100,0,0,22,0,0,0,-1--1--1,,1|(490,250)|
11,10,48,530,250,6,8,34,3,0,0,1,0,0,0
10,11,回復,530,267,15,8,40,3,0,0,-1,0,0,0
10,12,接触率,240,140,20,8,8,3,0,0,0,0,0,0
10,13,感染確率,350,130,25,8,8,3,0,0,0,0,0,0
10,14,総人口,310,370,20,8,8,3,0,0,0,0,0,0
10,15,初期感染者数,200,370,35,8,8,3,0,0,0,0,0,0
10,16,罹病期間,600,140,25,8,8,3,0,0,0,0,0,0
1,17,1,6,1,0,43,0,2,64,0,-1--1--1,|12||0-0-0,1|(245,305)|
1,18,2,6,1,0,43,0,2,64,0,-1--1--1,|12||0-0-0,1|(365,190)|
1,19,12,6,0,0,43,0,2,64,0,-1--1--1,|12||0-0-0,1|(275,195)|
1,20,13,6,0,0,43,0,2,64,0,-1--1--1,|12||0-0-0,1|(330,190)|
1,21,14,6,0,0,45,0,2,64,0,-1--1--1,|12||0-0-0,1|(310,320)|
1,22,2,10,1,0,43,0,2,64,0,-1--1--1,|12||0-0-0,1|(475,310)|
1,23,16,10,0,0,45,0,2,64,0,-1--1--1,|12||0-0-0,1|(565,195)|
1,24,14,1,0,0,0,0,0,64,0,-1--1--1,,1|(255,310)|
1,25,15,1,0,0,0,0,0,64,0,-1--1--1,,1|(200,310)|
1,26,15,2,1,0,0,0,0,64,0,-1--1--1,,1|(330,400)|
12,27,0,370,215,15,15,5,7,0,0,-1,0,0,0
R1
12,28,0,480,285,15,15,5,7,0,0,-1,0,0,0
B1
${CONTROL_TAIL(0, 100)}`;

export const SAMPLE_MODELS: SampleModel[] = [
  {
    id: 'teacup',
    name: { en: 'Teacup cooling', ja: 'ティーカップの冷却' },
    description: {
      en: 'A single stock with a balancing (goal-seeking) feedback loop.',
      ja: '1つのストックと負のフィードバックループ（目標追求型）のモデル。',
    },
    mdl: TEACUP,
  },
  {
    id: 'population',
    name: { en: 'Population with crowding', ja: '混雑効果のある人口モデル' },
    description: {
      en: 'S-shaped growth: births, deaths and a graphical function (lookup) for crowding.',
      ja: 'S字型成長：出生・死亡と混雑の影響を表すグラフ関数（ルックアップ）。',
    },
    mdl: POPULATION,
  },
  {
    id: 'sir-ja',
    name: { en: 'SIR epidemic (Japanese)', ja: '感染症SIRモデル' },
    description: {
      en: 'Classic SIR epidemic model with Japanese variable names.',
      ja: '日本語の変数名による古典的なSIR感染症モデル。',
    },
    mdl: SIR_JA,
  },
];
