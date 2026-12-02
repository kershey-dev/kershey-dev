// Phone-width versions of the wide SVGs, made by re-laying out crops of the originals.
// Static assets: node scripts/mobile.mjs   (reads and writes assets/)
// Generated images import cropView and stackViews from here.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const openTag = /<svg [^>]*>/;
const label = (svg) => (svg.match(/aria-label="([^"]*)"/) || [, ""])[1];

// Show only one region of an SVG.
export function cropView(svg, [x, y, w, h]) {
  return svg.replace(openTag, (tag) =>
    tag
      .replace(/ width="\d+"/, ` width="${w}"`)
      .replace(/ height="\d+"/, ` height="${h}"`)
      .replace(/viewBox="[^"]*"/, `viewBox="${x} ${y} ${w} ${h}"`)
  );
}

// Stack several regions of an SVG vertically in a narrower image.
export function stackViews(svg, width, regions, { gap = 8, background } = {}) {
  const inner = svg.slice(svg.match(openTag).index + svg.match(openTag)[0].length, svg.lastIndexOf("</svg>"));
  let y = 0;
  const parts = regions.map(([rx, ry, rw, rh]) => {
    const h = Math.round((width * rh) / rw);
    const part = `<svg x="0" y="${y}" width="${width}" height="${h}" viewBox="${rx} ${ry} ${rw} ${rh}">${inner}</svg>`;
    y += h + gap;
    return part;
  });
  const total = y - gap;
  const bg = background ? `<rect width="${width}" height="${total}" rx="10" fill="${background}"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${total}" viewBox="0 0 ${width} ${total}" role="img" aria-label="${label(svg)}">
${bg}
${parts.join("\n")}
</svg>
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = (n) => readFileSync(`assets/${n}.svg`, "utf8");
  const write = (n, svg) => writeFileSync(`assets/${n}-mobile.svg`, svg);

  // intro: headline, then the three cards stacked
  write("about", stackViews(read("about"), 320, [[0, 0, 480, 48], [0, 61, 292, 110], [304, 61, 292, 110], [609, 61, 291, 110]]));

  // terminal: narrow window around the text
  const term = read("currently")
    .replaceAll('width="898"', 'width="488"')
    .replace('x="450" y="23"', 'x="245" y="23"');
  write("currently", cropView(term, [0, 0, 490, 270]));

  write("stack", cropView(read("stack"), [0, 0, 420, 60]));
  for (const id of ["stack", "work", "currently", "activity"]) {
    write(`section-${id}`, cropView(read(`section-${id}`), [0, 0, 440, 52]));
  }
  console.log("mobile assets written");
}
