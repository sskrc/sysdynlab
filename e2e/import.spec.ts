import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { registerUser } from './helpers';

test('imports a Vensim .mdl file and simulates it', async ({ page }) => {
  await registerUser(page, 'Importer');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Import \.mdl/ }).click();
  await (await chooser).setFiles(resolve(dirname(fileURLToPath(import.meta.url)), '../packages/mdl/samples/teacup.mdl'));
  await expect(page.getByText(/3 variables|4 variables|variables/)).toBeVisible();
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.waitForURL(/\/p\//);
  await expect(page.getByRole('button', { name: /Model OK/ })).toBeVisible();
  await expect(page.locator('[data-name="Teacup Temperature"]')).toBeVisible();
});

const GRAPHS_MDL = String.raw`{UTF-8}
Population= INTEG (births, 100) ~ people ~ |
births = Population * birth rate ~ people/Year ~ |
birth rate = 0.03 ~ 1/Year ~ |
INITIAL TIME = 0 ~ Year ~ |
FINAL TIME = 50 ~ Year ~ |
TIME STEP = 1 ~ Year ~ |
SAVEPER = TIME STEP ~ Year ~ |
\\\---/// Sketch information - do not modify anything except names
V300  Do not put anything below this section - it will be ignored
*View 1
$192-192-192,0,Times New Roman|12||0-0-0|0-0-0|0-0-255|-1--1--1|-1--1--1|96,96,100,0
10,1,Population,300,150,40,20,3,3,0,0,0,0,0,0
10,2,births,150,150,25,8,8,3,0,0,0,0,0,0
10,3,birth rate,150,250,30,8,8,3,0,0,0,0,0,0
1,4,2,1,0,0,0,0,0,64,0,-1--1--1,,1|(225,150)|
1,5,3,2,0,0,0,0,0,64,0,-1--1--1,,1|(150,200)|
1,6,1,2,1,0,0,0,0,64,0,-1--1--1,,1|(225,110)|
12,7,0,600,150,150,90,3,188,0,0,1,0,0,0
Pop_graph
12,8,0,600,400,150,90,3,188,0,0,2,0,0,0
births,Table
12,9,0,950,150,150,90,3,188,0,0,1,0,0,0
phase
12,10,0,150,300,80,20,3,124,0,0,0,0,0,0
birth rate,0,0.1,0.01
///---\\\
:GRAPH Pop_graph
:TITLE Population overview
:SCALE
:VAR Population|People
:VAR births
:GRAPH phase
:TITLE Births vs population
:X-AXIS Population
:VAR births
:L<%^E!@
15:0,0,0,0,0,0
`;

test('imports graphs, tables and sliders placed on a Vensim sketch', async ({ page }) => {
  await registerUser(page, 'Graph importer');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Import \.mdl/ }).click();
  await (await chooser).setFiles({ name: 'graphs.mdl', mimeType: 'text/plain', buffer: Buffer.from(GRAPHS_MDL) });
  await expect(page.getByText(/warning/i)).toHaveCount(0);
  await expect(page.getByText('3 graphs/tables on the diagram')).toBeVisible();
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.waitForURL(/\/p\//);
  const canvas = page.locator('svg.touch-none').first();
  // custom graph with its title and both variables, drawn with live results
  const overview = canvas.locator('[data-name="Population overview"]');
  await expect(overview).toBeVisible();
  await expect(overview.locator('path[stroke-linejoin="round"]')).toHaveCount(2);
  // the Table tool output becomes a table
  await expect(canvas.locator('text', { hasText: /^Time$/ })).toBeVisible();
  // the phase plot keeps Population on the horizontal axis
  const phase = canvas.locator('[data-name="Births vs population"]');
  await expect(phase.locator('text', { hasText: 'Population →' })).toBeVisible();
  await phase.dblclick({ position: { x: 40, y: 10 } });
  await expect(page.getByLabel('Horizontal axis')).toHaveValue(/.+/);
  await expect(page.getByLabel('Horizontal axis').locator('option:checked')).toHaveText('Population');
  // the Vensim slider range is used by the slider next to the constant
  await expect(page.getByRole('slider', { name: 'birth rate' })).toHaveAttribute('aria-valuemax', '0.1');
  // and they are written back as Vensim output objects
  await page.getByRole('button', { name: 'More' }).first().click();
  await page.getByRole('menuitem', { name: 'Export' }).press('ArrowRight');
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Vensim model (.mdl)' }).click();
  const file = await (await download).path();
  const text = readFileSync(file, 'utf8');
  expect(text).toContain('3,188,0,0,1,0,0,0\nPopulation_overview');
  expect(text).toContain(':GRAPH Births_vs_population\n:TITLE Births vs population\n:X-AXIS Population');
  expect(text).toMatch(/:TABLE births\n:PRETTYNUM\n:VAR births/);
});

test('sliders of constants placed close together do not overlap', async ({ page }) => {
  const names = ['a', 'b', 'c', 'd'];
  const mdl = String.raw`{UTF-8}
x= INTEG (a + b + c + d, 1) ~ 1 ~ |
a = 0.2 ~ 1 ~ |
b = 0.4 ~ 1 ~ |
c = 5.7 ~ 1 ~ |
d = 1 ~ 1 ~ |
INITIAL TIME = 0 ~ Month ~ |
FINAL TIME = 10 ~ Month ~ |
TIME STEP = 1 ~ Month ~ |
SAVEPER = TIME STEP ~ Month ~ |
\\\---/// Sketch information - do not modify anything except names
V300  Do not put anything below this section - it will be ignored
*View 1
$192-192-192,0,Times New Roman|12||0-0-0|0-0-0|0-0-255|-1--1--1|-1--1--1|96,96,100,0
10,1,x,400,300,40,20,3,3,0,0,0,0,0,0
10,2,a,416,122,6,7,8,3,0,0,0,0,0,0
10,3,b,467,127,6,7,8,3,0,0,0,0,0,0
10,4,c,440,150,6,7,8,3,0,0,0,0,0,0
10,5,d,500,140,6,7,8,3,0,0,0,0,0,0
///---\\\
:L<%^E!@
15:0,0,0,0,0,0
`;
  await registerUser(page, 'Sliders');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Import \.mdl/ }).click();
  await (await chooser).setFiles({ name: 'close.mdl', mimeType: 'text/plain', buffer: Buffer.from(mdl) });
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.waitForURL(/\/p\//);
  const overlay = page.locator('svg.touch-none ~ div');
  const boxes = [];
  for (const n of names) {
    const thumb = overlay.getByRole('slider', { name: n, exact: true });
    await expect(thumb).toBeVisible();
    // the slider pill around the thumb
    boxes.push((await thumb.locator('xpath=ancestor::div[contains(@class,"rounded-full")][1]').boundingBox())!);
  }
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const [p, q] = [boxes[i], boxes[j]];
      const apart = p.x + p.width <= q.x || q.x + q.width <= p.x || p.y + p.height <= q.y || q.y + q.height <= p.y;
      expect(apart, `${names[i]} / ${names[j]}`).toBe(true);
    }
});
