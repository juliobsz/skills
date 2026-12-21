"""Build screenshot contact sheets and numeric blank-capture reports.
Uses no model tokens."""

import csv
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageStat


DATA = Path(__file__).parent / "data"
OUT = DATA / "sweep"
TILES = [("d-01-hero.png", 360), ("d-03-scroll.png", 360),
         ("m-01-hero.png", 100)]
CELL_W, CELL_H, GAP, MARGIN = 836, 241, 12, 12


def tile(path, width, font):
    result = Image.new("RGB", (width + 2, 205), "#dddddd")
    try:
        with Image.open(path) as source:
            preview = source.convert("RGB")
    except FileNotFoundError:
        preview, note = None, "missing"
    except (OSError, ValueError):  # a PNG cut short when its shoot was killed
        preview, note = None, "corrupt"
    if preview:
        preview.thumbnail((width, 203), Image.Resampling.LANCZOS)
        result.paste(preview, (1 + (width - preview.width) // 2,
                               1 + (203 - preview.height) // 2))
    else:
        ImageDraw.Draw(result).text((8, 90), note, font=font, fill="#555555")
    ImageDraw.Draw(result).rectangle((0, 0, width + 1, 204), outline="#888888")
    return result


def main():
    sites = json.loads((DATA / "sample.json").read_text(encoding="utf-8"))["sites"]
    OUT.mkdir(parents=True, exist_ok=True)
    try:
        font = ImageFont.load_default(size=14)
    except TypeError:
        font = ImageFont.load_default()

    for start in range(0, len(sites), 12):
        sheet = Image.new("RGB", (2 * MARGIN + 3 * CELL_W + 2 * GAP,
                                  2 * MARGIN + 4 * CELL_H + 3 * GAP), "white")
        draw = ImageDraw.Draw(sheet)
        for index, site in enumerate(sites[start:start + 12]):
            x = MARGIN + (index % 3) * (CELL_W + GAP)
            y = MARGIN + (index // 3) * (CELL_H + GAP)
            draw.text((x, y + 3), f"{site['slug']}  |  {site['tier']}  |  {site['split']}",
                      font=font, fill="black")
            for name, width in TILES:
                sheet.paste(tile(DATA / "evidence" / site["slug"] / "shots" / "home" / name,
                                 width, font), (x, y + 28))
                x += width + 8
        path = OUT / f"sheet-{start // 12 + 1:02d}.png"
        sheet.save(path)
        print(f"{path}: {sheet.width}x{sheet.height}")

    blanks, pages, missing = [], [], []
    scanned = 0
    for site in sites:
        slug = site["slug"]
        shots = DATA / "evidence" / slug / "shots"
        if not (shots / "home" / "d-01-hero.png").is_file():
            missing.append(slug)
        by_page = {path.name: [] for path in sorted(shots.iterdir()) if path.is_dir()} if shots.is_dir() else {}
        for path in sorted(shots.rglob("*.png")):
            page = path.parent.relative_to(shots).as_posix()
            try:
                with Image.open(path) as source:
                    preview = source.copy()
            except (OSError, ValueError):  # unreadable counts as blank: nothing to score in it
                preview = None
            if preview:
                preview.thumbnail((320, 320), Image.Resampling.LANCZOS)
            stddev = ImageStat.Stat(preview.convert("L")).stddev[0] if preview else 0.0
            by_page.setdefault(page, []).append((path.name, stddev))
            scanned += 1
            if stddev < 4:
                blanks.append((slug, page, path.name, stddev))
        for page, files in sorted(by_page.items()):
            hero = next((value for name, value in files if name == "d-01-hero.png"), "")
            pages.append((slug, site["tier"], site["split"], page, len(files),
                          sum(value < 4 for _, value in files), hero))

    for name, header, rows in [
        ("blank.tsv", ["slug", "page", "file", "stddev"], sorted(blanks)),
        ("pages.tsv", ["slug", "tier", "split", "page", "png_count", "blank_count",
                       "d-01-hero_stddev"], pages),
    ]:
        with (OUT / name).open("w", encoding="utf-8", newline="") as handle:
            writer = csv.writer(handle, delimiter="\t")
            writer.writerow(header)
            writer.writerows(rows)
    print(f"PNGs scanned: {scanned}")
    print("Flagged (slug, page):")
    for slug, tier, split, page, count, blank_count, hero in pages:
        if (hero != "" and hero < 4) or blank_count > count / 2:
            print(f"{slug}\t{page}")
    print("Missing home/d-01-hero.png:", ", ".join(missing) or "none")


if __name__ == "__main__":
    main()
