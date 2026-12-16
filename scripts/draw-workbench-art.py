"""Regenerate the six local shortcut illustrations with Pillow."""

from pathlib import Path

from PIL import Image, ImageColor, ImageDraw, ImageFilter, ImageOps


SIZE = (320, 264)
OUT = Path(__file__).resolve().parents[1] / 'src/assets/workbench'


def blank():
    return Image.new('RGBA', SIZE)


def gradient(mask, light, dark):
    shade = ImageOps.colorize(Image.linear_gradient('L'), light, dark)
    shade = shade.resize(SIZE).convert('RGBA')
    shade.putalpha(mask)
    return shade


def place(canvas, layer, angle=0, shift=(0, 0), shadow=5):
    layer = layer.rotate(angle, Image.Resampling.BICUBIC)
    if shadow:
        blur = layer.getchannel('A').filter(ImageFilter.GaussianBlur(shadow))
        ink = Image.new('RGBA', SIZE, '#1b2843')
        ink.putalpha(blur.point(lambda value: value * 24 // 100))
        canvas.alpha_composite(ink, (shift[0], shift[1] + 7))
    canvas.alpha_composite(layer, shift)


def slab(box, radius, light, dark, edge, depth=7):
    layer = blank()
    draw = ImageDraw.Draw(layer)
    x1, y1, x2, y2 = box
    draw.rounded_rectangle((x1, y1 + depth, x2, y2 + depth), radius, fill=edge)
    mask = Image.new('L', SIZE)
    ImageDraw.Draw(mask).rounded_rectangle(box, radius, fill=255)
    layer.alpha_composite(gradient(mask, light, dark))
    draw.rounded_rectangle(box, radius, outline=ImageColor.getrgb(light), width=2)
    return layer


def star(draw, x, y, size, color):
    draw.polygon([(x, y - size), (x + size // 4, y - size // 4), (x + size, y),
                  (x + size // 4, y + size // 4), (x, y + size), (x - size // 4, y + size // 4),
                  (x - size, y), (x - size // 4, y - size // 4)], fill=color)


def dashed_ring(draw, cx, cy, radius, color, width=3, segments=14, duty=0.5):
    box = (cx - radius, cy - radius, cx + radius, cy + radius)
    for index in range(segments):
        start = 360 * index / segments
        draw.arc(box, start, start + 360 * duty / segments, fill=color, width=width)


def paper(canvas):
    place(canvas, slab((98, 46, 232, 206), 18, '#8cb9fb', '#3b82dd', '#24539a'), -16, (16, -6))
    layer = slab((88, 38, 220, 212), 15, '#fffdf8', '#e8eaf2', '#a9b7ce')
    draw = ImageDraw.Draw(layer)
    draw.rounded_rectangle((108, 58, 168, 70), 6, fill='#4a87d6')
    draw.rounded_rectangle((108, 78, 196, 84), 3, fill='#b9c8dd')
    draw.rounded_rectangle((108, 90, 178, 96), 3, fill='#cfdae8')
    draw.rounded_rectangle((106, 108, 202, 160), 9, fill='#dbe8fa')
    for x, height in [(118, 22), (136, 32), (154, 16), (172, 26)]:
        draw.rounded_rectangle((x, 150 - height, x + 9, 150), 3, fill='#5b8fd6')
    trend = [(122, 136), (140, 126), (158, 132), (176, 116), (192, 120)]
    draw.line(trend, fill='#2f6ab8', width=3, joint='curve')
    for x, y in trend:
        draw.ellipse((x - 3, y - 3, x + 3, y + 3), fill='#fffdf8', outline='#2f6ab8', width=2)
    draw.rounded_rectangle((108, 176, 196, 182), 3, fill='#c3d0e2')
    draw.rounded_rectangle((108, 190, 168, 196), 3, fill='#d5dfec')
    place(canvas, layer, 9, (-10, 2))

    pen = blank()
    draw = ImageDraw.Draw(pen)
    draw.rounded_rectangle((228, 74, 248, 180), 9, fill='#4b83d3')
    draw.rounded_rectangle((228, 74, 248, 180), 9, outline='#2a5b9e', width=2)
    draw.rounded_rectangle((232, 84, 236, 148), 2, fill='#a3c8ff')
    draw.rounded_rectangle((228, 70, 248, 80), 5, fill='#2f5f9f')
    draw.rounded_rectangle((243, 88, 247, 108), 2, fill='#9cc4ff')
    draw.polygon([(228, 176), (248, 176), (238, 199)], fill='#33455f')
    draw.polygon([(233, 182), (243, 182), (238, 193)], fill='#e2ecf8')
    place(canvas, pen, -24, (2, -8), 3)


def books(canvas):
    rows = [
        ((58, 158, 260, 208), -7, (4, 10), '#a6d2c6', '#2e7d74', '#1d5b57'),
        ((54, 112, 256, 164), 5, (-6, 2), '#c8e6d3', '#4f9d86', '#377a68'),
        ((60, 66, 252, 120), -5, (6, -4), '#86cbb8', '#2f8a7c', '#1e645e'),
    ]
    for box, angle, shift, light, dark, edge in rows:
        layer = slab(box, 12, light, dark, edge, 8)
        draw = ImageDraw.Draw(layer)
        x1, y1, x2, y2 = box
        draw.rounded_rectangle((x1 + 10, y2 - 15, x2 - 10, y2 - 3), 5, fill='#fbf4dd')
        for step in range(3):
            draw.line((x1 + 14, y2 - 12 + step * 3, x2 - 14, y2 - 12 + step * 3),
                      fill='#e3d8bc', width=1)
        draw.line((x1 + 9, y1 + 12, x1 + 9, y2 - 18), fill=light, width=3)
        draw.rounded_rectangle((x1 + 28, y1 + 18, x1 + 98, y1 + 27), 4, fill='#eef8ea')
        draw.rounded_rectangle((x1 + 28, y1 + 34, x1 + 72, y1 + 40), 3, fill='#eef8ea')
        place(canvas, layer, angle, shift, 4)

    ribbon = blank()
    draw = ImageDraw.Draw(ribbon)
    draw.polygon([(176, 92), (196, 92), (196, 152), (186, 142), (176, 152)], fill='#f0b464')
    draw.line((180, 96, 180, 142), fill='#f8d39b', width=2)
    place(canvas, ribbon, -5, (6, -4), 2)

    draw = ImageDraw.Draw(canvas)
    star(draw, 238, 46, 11, '#a9dbcd')
    star(draw, 266, 68, 6, '#cbe9df')


def automation(canvas):
    draw = ImageDraw.Draw(canvas)
    dashed_ring(draw, 160, 126, 95, '#d9a56b', width=3)
    star(draw, 160, 224, 9, '#e3b271')

    for cx, cy, glyph in [(88, 56, 'clock'), (232, 56, 'check')]:
        draw.ellipse((cx - 21, cy - 21, cx + 21, cy + 21), fill='#fff6e7', outline='#d9a45f', width=3)
        draw.ellipse((cx - 14, cy - 14, cx + 14, cy + 14), outline='#f3d3a2', width=2)
        if glyph == 'clock':
            draw.line((cx, cy, cx, cy - 10), fill='#a9743c', width=3)
            draw.line((cx, cy, cx + 7, cy + 4), fill='#a9743c', width=3)
        else:
            draw.line([(cx - 9, cy + 1), (cx - 3, cy + 7), (cx + 9, cy - 6)],
                      fill='#a9743c', width=4, joint='curve')

    tile = slab((108, 70, 212, 176), 26, '#ffe6b5', '#e8a355', '#ac6c37', 9)
    draw = ImageDraw.Draw(tile)
    draw.rounded_rectangle((118, 80, 202, 166), 20, outline='#fff3d2', width=2)
    bolt = [(170, 90), (130, 138), (155, 138), (147, 166), (192, 118), (166, 118)]
    draw.polygon([(x, y + 4) for x, y in bolt], fill='#b9773d')
    draw.polygon(bolt, fill='#fff8e2')
    place(canvas, tile)


def picture(canvas):
    place(canvas, slab((67, 57, 248, 200), 19, '#cbc1eb', '#9079bb', '#63508e'), 15, (-13, -10))
    layer = slab((72, 57, 249, 201), 16, '#fff8ff', '#d8c7ea', '#8471a5')
    mask = Image.new('L', SIZE)
    ImageDraw.Draw(mask).rounded_rectangle((83, 68, 238, 189), 10, fill=255)
    scene = gradient(mask, '#6c6bb0', '#ffd4ab')
    draw = ImageDraw.Draw(scene)
    draw.ellipse((164, 92, 203, 131), fill='#ffe2ad')
    draw.polygon([(82, 164), (126, 110), (173, 157), (200, 127), (240, 157), (240, 190), (82, 190)],
                 fill='#8275a7')
    draw.polygon([(83, 178), (120, 151), (161, 176), (205, 153), (239, 168), (239, 190), (83, 190)],
                 fill='#514c84')
    draw.line((170, 184, 214, 176, 234, 178), fill='#e7b8b6', width=3)
    scene.putalpha(mask)
    layer.alpha_composite(scene)
    place(canvas, layer, -9, (8, 6))

    draw = ImageDraw.Draw(canvas)
    star(draw, 241, 52, 22, '#fbf0fe')
    star(draw, 270, 73, 10, '#aa87d7')
    star(draw, 68, 203, 11, '#d8a5da')


def video(canvas):
    film = slab((54, 77, 244, 176), 16, '#c3768a', '#72364f', '#56243d')
    draw = ImageDraw.Draw(film)
    for x in range(65, 231, 21):
        for y in (85, 160):
            draw.rounded_rectangle((x, y, x + 11, y + 8), 2, fill='#fbd8dc')
    for x in (70, 128, 186):
        draw.rounded_rectangle((x, 102, x + 45, 151), 4, fill='#d993a0')
    place(canvas, film, 16, (-8, 7))

    clip = slab((100, 96, 253, 200), 22, '#ffe0d9', '#d47d8c', '#9c4f65')
    draw = ImageDraw.Draw(clip)
    draw.rounded_rectangle((113, 108, 240, 186), 14, fill='#933e60')
    draw.ellipse((151, 121, 204, 174), fill='#f9b3b4', outline='#ffd8d4', width=2)
    draw.polygon([(172, 134), (172, 161), (191, 148)], fill='#fff2e4')
    place(canvas, clip, -8)

    draw = ImageDraw.Draw(canvas)
    star(draw, 259, 72, 17, '#d9819b')
    star(draw, 278, 91, 8, '#eed1da')


def agent(canvas):
    tile = slab((102, 60, 214, 178), 28, '#c3cbf5', '#6673bd', '#4a548f', 9)
    draw = ImageDraw.Draw(tile)
    draw.line((158, 60, 158, 40), fill='#4a548f', width=4)
    draw.ellipse((150, 26, 166, 42), fill='#8f9ae0', outline='#4a548f', width=2)
    draw.rounded_rectangle((120, 84, 196, 152), 18, fill='#f8f9ff', outline='#dfe3fa', width=2)
    draw.ellipse((137, 108, 151, 122), fill='#5a67b4')
    draw.ellipse((165, 108, 179, 122), fill='#5a67b4')
    draw.arc((142, 120, 174, 144), 20, 160, fill='#8a95d6', width=3)
    draw.rounded_rectangle((94, 102, 108, 132), 6, fill='#7d88cc')
    draw.rounded_rectangle((208, 102, 222, 132), 6, fill='#7d88cc')
    place(canvas, tile)

    draw = ImageDraw.Draw(canvas)
    star(draw, 234, 58, 12, '#b7c0f0')
    star(draw, 82, 198, 9, '#aab5ec')


def tasks(canvas):
    place(canvas, slab((84, 46, 231, 207), 20, '#b1bdf3', '#697bb5', '#4c5785'), -16, (13, -3))
    layer = slab((80, 46, 219, 209), 17, '#fdfcff', '#e1e3f4', '#95a1cb')
    draw = ImageDraw.Draw(layer)
    draw.rounded_rectangle((115, 38, 187, 62), 10, fill='#706cb3', outline='#9e9bd3', width=2)
    for y in (83, 118, 153):
        draw.rounded_rectangle((101, y, 124, y + 23), 6, fill='#b8c3ec')
        draw.line([(107, y + 12), (112, y + 17), (120, y + 7)], fill='#515b9c', width=4, joint='curve')
        draw.rounded_rectangle((135, y + 8, 197 if y != 118 else 182, y + 14), 3, fill='#9aa4c6')
    place(canvas, layer, 9, (-13, 0))

    badge = slab((193, 149, 261, 217), 34, '#a6b5f5', '#616fba', '#485392', 5)
    draw = ImageDraw.Draw(badge)
    draw.ellipse((204, 160, 244, 200), outline='#c9d0f3', width=5)
    draw.arc((204, 160, 244, 200), -90, 190, fill='#fff6e3', width=5)
    draw.ellipse((220, 156, 228, 164), fill='#fff6e3')
    draw.ellipse((200, 176, 208, 184), fill='#fff6e3')
    place(canvas, badge)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for name, paint in [('office', paper), ('knowledge', books), ('automations', automation),
                        ('image', picture), ('video', video), ('tasks', tasks), ('agent', agent)]:
        canvas = blank()
        paint(canvas)
        canvas.crop((26, 21, 294, 238)).resize((224, 182), Image.Resampling.LANCZOS).save(
            OUT / f'{name}.webp', quality=91, method=6,
        )


if __name__ == '__main__':
    main()
