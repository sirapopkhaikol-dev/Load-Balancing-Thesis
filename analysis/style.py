"""หน้าตาของกราฟทุกรูปในงานนี้ สีผูกกับอัลกอริทึม จึงเหมือนกันทุกรูป"""

from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import PathPatch
from matplotlib.path import Path as Outline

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
    fig.text(0.02, top, text, fontsize=14, fontweight="bold", va="top")
    fig.text(0.02, top - 0.4 / fig.get_figheight(), subtitle, fontsize=10.5, color=MUTED, va="top")


def rounded_barh(ax, y: float, width: float, color: str, height: float = 0.42) -> None:
    """แท่งแนวนอนที่มุมมนเฉพาะปลายด้านข้อมูล ฐานเป็นเหลี่ยม (ต้องตั้ง xlim/ylim ก่อนเรียก)"""
    ax.figure.canvas.draw()
    corner = 4 * ax.figure.dpi / 72
    origin, edge = ax.transData.inverted().transform([(0, 0), (corner, corner)])
    rx, ry = abs(edge - origin)
    width, low, high = max(width, rx), y - height / 2, y + height / 2
    outline = Outline(
        [(0, low), (width - rx, low), (width, low), (width, low + ry), (width, high - ry), (width, high), (width - rx, high), (0, high), (0, low)],
        [Outline.MOVETO, Outline.LINETO, Outline.CURVE3, Outline.CURVE3, Outline.LINETO, Outline.CURVE3, Outline.CURVE3, Outline.LINETO, Outline.CLOSEPOLY])
    ax.add_patch(PathPatch(outline, facecolor=color, linewidth=0, clip_on=False, zorder=3))


def value_label(ax, x: float, y: float, text: str) -> None:
    """ตัวเลขต่อท้ายแท่ง มีพื้นขาวรองเพื่อให้อ่านออกแม้ทับเส้นเกณฑ์"""
    ax.annotate(text, (x, y), xytext=(6, 0), textcoords="offset points", va="center", fontweight="bold", zorder=6,
                bbox={"facecolor": SURFACE, "edgecolor": "none", "pad": 1.5})


def save(fig, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=160)
    plt.close(fig)
    print("wrote", path)
