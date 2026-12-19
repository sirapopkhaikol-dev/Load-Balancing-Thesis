"""หน้าตาของกราฟทุกรูปในงานนี้ สีผูกกับอัลกอริทึม จึงเหมือนกันทุกรูป"""

from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

INK, MUTED, GRID, AXIS, SURFACE = "#191919", "#666666", "#e7e7e7", "#c2c2c2", "#ffffff"
BLUE, ORANGE, AQUA = "#257de0", "#f47230", "#00b894"
POLICY = {"rr": ("Round Robin", BLUE), "wrr": ("Weighted RR", ORANGE), "wlc": ("Weighted Least Connections", AQUA)}

plt.rcParams.update({
    "font.family": ["Noto Sans Thai", "Noto Sans", "DejaVu Sans"], "font.size": 11,
    "figure.facecolor": SURFACE, "axes.facecolor": SURFACE, "savefig.facecolor": SURFACE,
    "text.color": INK, "axes.labelcolor": MUTED, "xtick.color": MUTED, "ytick.color": MUTED,
    "axes.edgecolor": AXIS, "axes.linewidth": 1, "axes.spines.top": False, "axes.spines.right": False,
    "axes.grid": True, "grid.color": GRID, "grid.linewidth": 1, "axes.axisbelow": True,
    "xtick.major.size": 0, "ytick.major.size": 0, "lines.linewidth": 2, "lines.solid_capstyle": "round",
})


def title(fig, text: str, subtitle: str, top: float = 0.97) -> None:
    """หัวเรื่องบอกข้อสรุป บรรทัดรองบอกว่าวัดอะไร"""
    fig.text(0.02, top, text, fontsize=14, fontweight="semibold", va="top")
    fig.text(0.02, top - 0.4 / fig.get_figheight(), subtitle, fontsize=10.5, color=MUTED, va="top")


def rounded_barh(ax, y: float, width: float, color: str, height: float = 0.42) -> None:
    """แท่งแนวนอนที่มุมมนเฉพาะปลายด้านข้อมูล ฐานเป็นเหลี่ยม"""
    from matplotlib.patches import FancyBboxPatch, Rectangle
    fig = ax.figure
    fig.canvas.draw()
    px = ax.transData.inverted().transform([(0, 0), (4 * fig.dpi / 72, 4 * fig.dpi / 72)])
    rx, ry = abs(px[1][0] - px[0][0]), abs(px[1][1] - px[0][1])
    width = max(width, 2 * rx)
    ax.add_patch(FancyBboxPatch((rx, y - height / 2 + ry), width - 2 * rx, height - 2 * ry, color=color, linewidth=0,
                                boxstyle=f"round,pad={rx},rounding_size={rx}", mutation_aspect=ry / rx, clip_on=False, zorder=3))
    ax.add_patch(Rectangle((0, y - height / 2), width / 2, height, color=color, linewidth=0, zorder=3))


def save(fig, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=160)
    plt.close(fig)
    print("wrote", path)
