"""Build the Hackday 2.0 FIN06 deck (python-pptx). Run: python3 scripts/make_deck.py OUT.pptx"""
import sys
from pptx import Presentation
from pptx.util import Inches, Pt, Emu
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR

OUT = sys.argv[1] if len(sys.argv) > 1 else 'MuleScope_FIN06.pptx'
IMG = sys.argv[2] if len(sys.argv) > 2 else 'docs/img'
BG = RGBColor(0x0B, 0x0C, 0x12); PANEL = RGBColor(0x15, 0x18, 0x26); LINE = RGBColor(0x24, 0x28, 0x40)
TEXT = RGBColor(0xE8, 0xE9, 0xF2); MUTED = RGBColor(0x8B, 0x8F, 0xA8); ACC = RGBColor(0x7B, 0x78, 0xFF); ACC0 = RGBColor(0x53, 0x50, 0xD1)
RED = RGBColor(0xFF, 0x4D, 0x5E); GREEN = RGBColor(0x3D, 0xDC, 0x97); AMBER = RGBColor(0xFF, 0xB0, 0x20); TEAL = RGBColor(0x36, 0xC5, 0xD6)
HEAD = 'Syne'; MONO = 'IBM Plex Mono'

prs = Presentation()
prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
BLANK = prs.slide_layouts[6]


def bg(slide):
    f = slide.background.fill; f.solid(); f.fore_color.rgb = BG


def box(slide, x, y, w, h, fill=PANEL, line=LINE, radius=True):
    s = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE if radius else MSO_SHAPE.RECTANGLE, Inches(x), Inches(y), Inches(w), Inches(h))
    s.fill.solid(); s.fill.fore_color.rgb = fill
    if line is None: s.line.fill.background()
    else: s.line.color.rgb = line; s.line.width = Pt(1)
    if radius: s.adjustments[0] = 0.08
    s.shadow.inherit = False
    return s


def text(slide, x, y, w, h, runs, size=16, color=TEXT, font=MONO, bold=False, align=PP_ALIGN.LEFT, anchor=MSO_ANCHOR.TOP, spacing=1.15):
    tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame; tf.word_wrap = True; tf.vertical_anchor = anchor
    tf.margin_left = tf.margin_right = Inches(0.05); tf.margin_top = tf.margin_bottom = Inches(0.02)
    paras = runs if isinstance(runs, list) else [runs]
    for i, p in enumerate(paras):
        para = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        para.alignment = align; para.line_spacing = spacing
        parts = p if isinstance(p, list) else [(p, {})] if isinstance(p, str) else [p]
        for part in parts:
            t, o = (part, {}) if isinstance(part, str) else part
            r = para.add_run(); r.text = t
            r.font.size = Pt(o.get('size', size)); r.font.name = o.get('font', font)
            r.font.bold = o.get('bold', bold); r.font.color.rgb = o.get('color', color)
        if isinstance(p, list) or isinstance(p, str):
            pass
        para.space_after = Pt(o.get('after', 6) if isinstance(parts[-1], tuple) else 6)
    return tb


def header(slide, n, title, kicker):
    bg(slide)
    bar = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, 0, 0, prs.slide_width, Inches(0.08)); bar.fill.solid(); bar.fill.fore_color.rgb = ACC0; bar.line.fill.background()
    text(slide, 0.6, 0.35, 9, 0.35, f'{n:02d} · {kicker}', size=12, color=ACC, bold=True)
    text(slide, 0.6, 0.68, 12, 0.8, title, size=34, font=HEAD, bold=True)
    text(slide, 9.3, 0.35, 3.45, 0.35, 'MuleScope · FIN06', size=11, color=MUTED, align=PP_ALIGN.RIGHT)
    text(slide, 0.6, 7.05, 12.1, 0.3, 'Hackday 2.0 by Decodep · Team Mahak & Roshini · All data synthetic', size=9, color=MUTED)


def bullets(slide, x, y, w, h, items, size=15, gap=10):
    tb = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
    tf = tb.text_frame; tf.word_wrap = True
    for i, it in enumerate(items):
        para = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        para.space_after = Pt(gap); para.line_spacing = 1.12
        head, rest = it if isinstance(it, tuple) else (None, it)
        r = para.add_run(); r.text = '▸ '; r.font.color.rgb = ACC; r.font.size = Pt(size); r.font.name = MONO
        if head:
            r = para.add_run(); r.text = head + '  '; r.font.bold = True; r.font.color.rgb = TEXT; r.font.size = Pt(size); r.font.name = MONO
        r = para.add_run(); r.text = rest; r.font.color.rgb = RGBColor(0xC9, 0xCB, 0xE0); r.font.size = Pt(size); r.font.name = MONO
    return tb


def stat(slide, x, y, w, h, value, label, color=TEXT):
    box(slide, x, y, w, h)
    text(slide, x + 0.2, y + 0.15, w - 0.4, 0.8, value, size=34, font=HEAD, bold=True, color=color)
    text(slide, x + 0.2, y + h - 0.75, w - 0.4, 0.65, label, size=11, color=MUTED)


def image(slide, path, x, y, w):
    pic = slide.shapes.add_picture(path, Inches(x), Inches(y), width=Inches(w))
    pic.line.color.rgb = LINE; pic.line.width = Pt(1)
    return pic


# ---------- cover ----------
s = prs.slides.add_slide(BLANK); bg(s)
image(s, f'{IMG}/overview.png', 6.4, 0.9, 6.5)
text(s, 0.7, 1.2, 5.6, 0.4, 'HACKDAY 2.0 · CHALLENGE FIN06', size=13, color=ACC, bold=True)
text(s, 0.7, 1.7, 5.6, 1.2, 'MuleScope', size=60, font=HEAD, bold=True)
text(s, 0.7, 2.9, 5.6, 1.4, 'Cross-bank money-mule network detection with explainable graph risk scoring', size=20, color=TEXT)
text(s, 0.7, 4.5, 5.6, 1.2, [[('95.2%', {'color': GREEN, 'bold': True, 'size': 18}), ('  precision     ', {'color': MUTED, 'size': 13}), ('85.6%', {'color': GREEN, 'bold': True, 'size': 18}), ('  recall', {'color': MUTED, 'size': 13})], [('~3', {'color': GREEN, 'bold': True, 'size': 18}), ('  false positives vs 151 for a volume rule', {'color': MUTED, 'size': 13})]])
text(s, 0.7, 6.3, 5.6, 0.6, [[('Team ', {'color': MUTED, 'size': 13}), ('Mahak & Roshini', {'bold': True, 'size': 13})], [('Live demo + repo links in the submission form', {'color': MUTED, 'size': 11})]])

# ---------- 1 problem ----------
s = prs.slides.add_slide(BLANK); header(s, 1, 'Mule rings hide across banks', 'Problem statement')
stat(s, 0.6, 1.75, 3.9, 1.6, '₹22,495 Cr', 'lost by Indians to cyber fraud in 2025 (news reports citing I4C data)', RED)
stat(s, 4.7, 1.75, 3.9, 1.6, '1.3 M+', 'mule accounts frozen by authorities (MHA / I4C, news reports)', AMBER)
stat(s, 8.8, 1.75, 3.9, 1.6, '1 bank', 'sees only its own book; a ring routes money through several', ACC)
bullets(s, 0.6, 3.75, 12.1, 3.2, [
    ('Stolen money moves in minutes:', 'victims pay a "collector" account that splits funds and forwards them through other banks before cash-out.'),
    ('Each bank sees a fragment:', 'a loop or hop chain that crosses banks never looks complete inside one bank\'s data.'),
    ('Legitimate hubs look suspicious:', 'merchants, payroll and billers also have huge fan-in and fan-out, so volume rules drown analysts in false alarms.'),
    ('Black-box scores do not help investigators:', 'freezing an account needs a reason a bank, a customer and police can understand.'),
], size=15)

# ---------- 2 solution ----------
s = prs.slides.add_slide(BLANK); header(s, 2, 'MuleScope: see the whole ring, explain every flag', 'Proposed solution')
image(s, f'{IMG}/overview.png', 6.55, 1.65, 6.2)
bullets(s, 0.6, 1.7, 5.8, 4.0, [
    ('Graph risk engine:', '8 transparent signals plus graph propagation score every account 0–100.'),
    ('Reason codes:', 'each alert says why, e.g. "forwarded 94% within 6h to 3 other banks".'),
    ('Hub suppression:', 'merchant and payroll behaviour lowers the score, so legit hubs stay quiet.'),
    ('Consortium view:', 'banks join the graph on pseudonymous account tokens; rings appear end to end.'),
    ('Cluster mapping + case file:', 'mule clusters labelled by typology, exportable for investigators.'),
], size=14)
box(s, 0.6, 5.75, 5.8, 1.15, fill=RGBColor(0x1A, 0x19, 0x3A), line=ACC0)
text(s, 0.8, 5.85, 5.5, 1.0, [[('Live demo: ', {'bold': True, 'color': ACC}), ('press "Inject mule ring" and a brand-new ring is planted and caught in ~40 ms, with precision and recall updating on screen.', {'size': 13})]], size=13)

# ---------- 3 users ----------
s = prs.slides.add_slide(BLANK); header(s, 3, 'Who uses it', 'Target users')
users = [
    ('Bank fraud & AML analysts', 'Ranked alert queue with reasons, money trail and one-click case export instead of 150 noisy alerts a day.', RED),
    ('Bank consortia & regulators', 'A shared mule-intelligence layer in the spirit of RBI\'s MuleHunter.AI, without sharing raw customer data.', ACC),
    ('Cyber police / I4C', 'Cluster maps that show collector, layer and cash-out accounts across banks, ready for freeze requests.', AMBER),
    ('Payment apps & PSPs', 'Score payees before a transfer goes through and warn the sender in the golden hour.', TEAL),
]
for i, (t, d, c) in enumerate(users):
    x = 0.6 + (i % 2) * 6.15; y = 1.75 + (i // 2) * 2.55
    box(s, x, y, 5.95, 2.35)
    bar = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(x), Inches(y + 0.25), Inches(0.08), Inches(1.85)); bar.fill.solid(); bar.fill.fore_color.rgb = c; bar.line.fill.background()
    text(s, x + 0.35, y + 0.25, 5.4, 0.5, t, size=20, font=HEAD, bold=True)
    text(s, x + 0.35, y + 0.9, 5.4, 1.4, d, size=14, color=RGBColor(0xC9, 0xCB, 0xE0))

# ---------- 4 technical ----------
s = prs.slides.add_slide(BLANK); header(s, 4, 'How it works', 'Technical approach')
steps = [('Synthetic ledger', '6 banks · ~615 accounts\n~13k txns · 30 days'), ('Features', 'pass-through, dwell,\ncross-bank, loops'), ('Scoring', '8 reason codes\n+ hub suppression'), ('Graph pass', 'risk propagation\nover money flow'), ('Clusters', 'typology labels\n+ case export')]
for i, (t, d) in enumerate(steps):
    x = 0.6 + i * 2.5
    box(s, x, 1.7, 2.2, 1.35, fill=RGBColor(0x1A, 0x19, 0x3A), line=ACC0)
    text(s, x + 0.1, 1.78, 2.0, 0.4, t, size=15, font=HEAD, bold=True, align=PP_ALIGN.CENTER)
    text(s, x + 0.1, 2.2, 2.0, 0.8, d, size=11, color=MUTED, align=PP_ALIGN.CENTER)
    if i < 4:
        a = s.shapes.add_shape(MSO_SHAPE.RIGHT_ARROW, Inches(x + 2.23), Inches(2.25), Inches(0.24), Inches(0.25)); a.fill.solid(); a.fill.fore_color.rgb = ACC; a.line.fill.background()
codes = [('R1', 'Rapid pass-through'), ('R2', 'Fan-in → fan-out'), ('R3', 'Cross-bank hops'), ('R4', 'Structuring < ₹50k'), ('R5', 'New account, high velocity'), ('R6', 'Time-ordered circular loop'), ('R7', 'Cash-out via ATM / off-ramp'), ('R8', 'Linked to risky cluster'), ('H1', 'Legit hub profile (−)')]
tb = s.shapes.add_table(len(codes), 2, Inches(0.6), Inches(3.35), Inches(5.0), Inches(3.5)).table
tb.columns[0].width = Inches(0.8); tb.columns[1].width = Inches(4.2)
for row in tb.rows: row.height = Inches(0.36)
for r, (c, d) in enumerate(codes):
    for ci, val in enumerate((c, d)):
        cell = tb.cell(r, ci); cell.fill.solid(); cell.fill.fore_color.rgb = PANEL if r % 2 == 0 else RGBColor(0x11, 0x13, 0x1C)
        cell.margin_top = cell.margin_bottom = Inches(0.03)
        p = cell.text_frame.paragraphs[0]; run = p.add_run(); run.text = val
        run.font.size = Pt(12); run.font.name = MONO; run.font.bold = ci == 0
        run.font.color.rgb = (TEAL if c == 'H1' else RED) if ci == 0 else TEXT
image(s, f'{IMG}/inspector.png', 5.9, 3.35, 6.85)
text(s, 0.6, 6.88, 12, 0.2, '', size=8)

# ---------- 5 market ----------
s = prs.slides.add_slide(BLANK); header(s, 5, 'Fewer false alarms, more rings stopped', 'Market & business potential')
stat(s, 0.6, 1.75, 2.9, 1.55, '−98%', 'false positives vs a volume rule (151 → ~3 per dataset)', GREEN)
stat(s, 3.65, 1.75, 2.9, 1.55, '2.9×', 'more mules caught than the volume rule', GREEN)
stat(s, 6.7, 1.75, 2.9, 1.55, '0', 'merchants or payroll accounts flagged, in 20 test runs', GREEN)
stat(s, 9.75, 1.75, 2.95, 1.55, '+32 pts', 'recall gained when banks join the graph (54% → 86%)', ACC)
bullets(s, 0.6, 3.65, 6.2, 3.3, [
    ('Who pays:', 'banks (scheduled commercial, small finance, co-operative), payment banks and PSPs, all under pressure from RBI to curb mule accounts.'),
    ('Why now:', 'RBI pushed banks to collaborate on MuleHunter.AI, and digital payment fraud keeps rising with UPI volume.'),
    ('Value:', 'analyst hours saved on false alarms, faster freezes inside the golden hour, fewer victim losses.'),
], size=14)
box(s, 7.1, 3.65, 5.6, 3.2)
text(s, 7.35, 3.8, 5.2, 0.4, 'Business model', size=18, font=HEAD, bold=True)
bullets(s, 7.35, 4.35, 5.2, 2.5, [
    ('Per-bank SaaS:', 'priced by accounts monitored; runs on-premise for data residency.'),
    ('Consortium utility:', 'membership fee for the shared token graph and typology updates.'),
    ('API for PSPs:', 'per-call payee risk score before a transfer.'),
], size=13, gap=8)

# ---------- 6 scale ----------
s = prs.slides.add_slide(BLANK); header(s, 6, 'Built to grow from demo to national scale', 'Scalability & future scope')
cols = [
    ('Today', ['Features and scoring are linear in transactions: 13k txns scored in ~40 ms in a browser', 'No backend, no keys; the same engine runs in Node for batch evaluation', 'Deterministic synthetic generator for repeatable tests and CI']),
    ('Scale-out', ['Stream UPI / IMPS events (Kafka) into incremental feature updates', 'Graph store (Neo4j / TigerGraph) for multi-hop queries over billions of edges', 'Per-bank scoring nodes; only tokens and edge summaries leave the bank']),
    ('Future scope', ['Graph neural network (GNN) scorer trained alongside rules, as in IBM\'s Multi-GNN research', 'Private set intersection for privacy-preserving cross-bank joins', 'API compatible with the I4C suspect registry; regional-language alerts for customers']),
]
for i, (t, items) in enumerate(cols):
    x = 0.6 + i * 4.1
    box(s, x, 1.75, 3.9, 5.1)
    text(s, x + 0.25, 1.9, 3.4, 0.5, t, size=20, font=HEAD, bold=True, color=[GREEN, ACC, AMBER][i])
    bullets(s, x + 0.25, 2.55, 3.45, 4.2, items, size=13, gap=12)

# ---------- 7 more time ----------
s = prs.slides.add_slide(BLANK); header(s, 7, 'If we had more time', 'Next steps')
bullets(s, 0.6, 1.8, 7.2, 5.0, [
    ('Learned scorer:', 'train a GNN on thousands of synthetic graphs and blend it with the reason-code engine, keeping explanations.'),
    ('Real-time:', 'a UPI event simulator with sub-second scoring and an alert stream for analysts.'),
    ('Privacy join:', 'salted-hash tokens plus private set intersection, so banks link accounts without revealing customers.'),
    ('Analyst feedback loop:', 'confirmed and dismissed alerts retune weights automatically.'),
    ('Adversarial testing:', 'mules that slow down, split smaller or borrow merchant behaviour, to harden the rules.'),
    ('Pilot:', 'run on anonymised data with a co-operative or small finance bank.'),
], size=15, gap=12)
box(s, 8.2, 1.8, 4.5, 5.0, fill=RGBColor(0x1A, 0x19, 0x3A), line=ACC0)
text(s, 8.45, 2.0, 4.0, 0.5, 'Honest evaluation', size=20, font=HEAD, bold=True, color=ACC)
text(s, 8.45, 2.65, 4.0, 4.0, [
    [('Weights tuned on one seed, tested on 20 unseen seeds.', {'size': 13})],
    [('Precision ', {'color': MUTED, 'size': 13}), ('95.2% ± 1.5', {'bold': True, 'color': GREEN, 'size': 13})],
    [('Recall ', {'color': MUTED, 'size': 13}), ('85.6% ± 5.8', {'bold': True, 'color': GREEN, 'size': 13})],
    [('Rings found ', {'color': MUTED, 'size': 13}), ('99.4%', {'bold': True, 'color': GREEN, 'size': 13})],
    [('One bank alone: recall ', {'color': MUTED, 'size': 13}), ('53.7%', {'bold': True, 'color': RED, 'size': 13})],
    [('Data includes hard negatives: chit funds, remittances, salary sweeps, cash vendors, near-₹50k rent.', {'size': 12, 'color': MUTED})],
], size=13, spacing=1.25)

prs.save(OUT)
print('saved', OUT)
