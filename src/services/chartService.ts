import { createCanvas } from '@napi-rs/canvas';
import { Chart, registerables } from 'chart.js';
import type {
  CompletionHeatmapData,
  DailyEntry,
  GlobalDailyEntry,
  WeeklyOverallEntry,
} from './statsService';

Chart.register(...registerables);

const BG_COLOR = '#1e1f22';
const TEXT_COLOR = '#f2f3f5';
const MUTED_COLOR = '#b5bac1';
const GRID_COLOR = 'rgba(255, 255, 255, 0.08)';
const FONT_FAMILY = 'sans-serif';

export interface BarChartOptions {
  title: string;
  subtitle?: string;
  labels: string[];
  data: number[];
  errorBars?: number[];
  yAxisLabel?: string;
  color?: string | string[];
  width?: number;
  height?: number;
}

const backgroundPlugin = {
  id: 'pactBackground',
  beforeDraw(chart: any): void {
    const ctx = chart.ctx;
    ctx.save();
    ctx.fillStyle = BG_COLOR;
    ctx.fillRect(0, 0, chart.canvas.width, chart.canvas.height);
    ctx.restore();
  },
};

const errorBarPlugin = {
  id: 'pactErrorBars',
  afterDatasetsDraw(chart: any): void {
    const dataset = chart.data.datasets[0];
    const errors: number[] | undefined = dataset.errorBars;
    if (!errors || !errors.some(e => Number(e) > 0)) return;

    const meta = chart.getDatasetMeta(0);
    const yScale = chart.scales.y;
    const ctx = chart.ctx;

    ctx.save();
    ctx.strokeStyle = '#fee75c'; // bright yellow, clearly visible over blue bars
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';

    meta.data.forEach((bar: any, i: number) => {
      const err = Number(errors[i]) || 0;
      if (err <= 0) return;
      const value = Number(dataset.data[i]) || 0;
      const yTop = yScale.getPixelForValue(value + err);
      const yBottom = yScale.getPixelForValue(Math.max(0, value - err));
      const x = bar.x;
      const cap = 8;

      ctx.beginPath();
      ctx.moveTo(x, yTop);
      ctx.lineTo(x, yBottom);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(x - cap, yTop);
      ctx.lineTo(x + cap, yTop);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(x - cap, yBottom);
      ctx.lineTo(x + cap, yBottom);
      ctx.stroke();
    });

    ctx.restore();
  },
};

export function renderBarChart(options: BarChartOptions): Buffer {
  const width = options.width ?? 820;
  const height = options.height ?? 400;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = BG_COLOR;
  ctx.fillRect(0, 0, width, height);

  const errors = options.errorBars;
  const maxWithError = Math.max(
    0,
    ...options.data.map((value, i) => Number(value) + (errors ? Number(errors[i]) || 0 : 0))
  );

  const colors = Array.isArray(options.color)
    ? options.color
    : options.data.map(() => options.color || '#5865f2');

  const chart = new Chart(ctx as any, {
    type: 'bar',
    data: {
      labels: options.labels,
      datasets: [
        {
          label: options.yAxisLabel || 'Value',
          data: options.data,
          backgroundColor: colors,
          hoverBackgroundColor: colors,
          borderRadius: 5,
          borderSkipped: false,
          maxBarThickness: 48,
          categoryPercentage: 0.82,
          barPercentage: 0.86,
          errorBars: errors,
        } as any,
      ],
    },
    options: {
      animation: false,
      responsive: false,
      maintainAspectRatio: false,
      devicePixelRatio: 1,
      layout: {
        padding: { top: 64, right: 18, bottom: 8, left: 8 },
      },
      plugins: {
        legend: { display: false },
        title: { display: false },
        tooltip: { enabled: false },
      },
      scales: {
        x: {
          grid: { display: false },
          border: { display: false },
          ticks: {
            color: MUTED_COLOR,
            font: { family: FONT_FAMILY, size: 11 },
            maxRotation: 0,
            autoSkip: false,
          },
        },
        y: {
          beginAtZero: true,
          suggestedMax: maxWithError > 0 ? Math.max(1, Math.ceil(maxWithError * 1.12)) : undefined,
          grid: { color: GRID_COLOR, drawTicks: false },
          border: { display: false },
          title: options.yAxisLabel
            ? {
                display: true,
                text: options.yAxisLabel,
                color: MUTED_COLOR,
                font: { family: FONT_FAMILY, size: 12 },
              }
            : { display: false },
          ticks: {
            color: MUTED_COLOR,
            font: { family: FONT_FAMILY, size: 11 },
            precision: 0,
          },
        },
      },
    },
    plugins: [backgroundPlugin, errorBarPlugin],
  } as any);

  // Draw header text ourselves for consistent styling
  ctx.fillStyle = TEXT_COLOR;
  ctx.font = `bold 18px ${FONT_FAMILY}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(options.title, 24, 28);

  if (options.subtitle) {
    ctx.fillStyle = MUTED_COLOR;
    ctx.font = `12px ${FONT_FAMILY}`;
    ctx.fillText(options.subtitle, 24, 48);
  }

  const buffer = canvas.toBuffer('image/png');
  chart.destroy();
  return buffer;
}

export function renderDailyActivityChart(entries: DailyEntry[]): Buffer {
  return renderBarChart({
    title: 'Daily Activity — Last 14 Days',
    subtitle: 'Total focus minutes per day (your timezone)',
    labels: entries.map(e => e.dateKey.slice(5)),
    data: entries.map(e => e.minutes),
    yAxisLabel: 'Focus minutes',
    color: '#5865f2',
  });
}

export function renderWeeklyTrackingChart(entries: DailyEntry[]): Buffer {
  const maxIndex = entries.length - 1;
  return renderBarChart({
    title: 'Weekly Tracking — Focus Minutes per Day',
    subtitle: 'One bar per day — last 7 days (your timezone)',
    labels: entries.map((e, i) => {
      const [y, m, d] = e.dateKey.split('-').map(Number);
      const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
      return `${day} ${e.dateKey.slice(5)}`;
    }),
    data: entries.map(e => e.minutes),
    yAxisLabel: 'Focus minutes',
    color: entries.map((_, i) => (i === maxIndex ? '#57f287' : '#5865f2')),
    width: 760,
    height: 380,
  });
}

export function renderOverallWeeklyChart(weeks: WeeklyOverallEntry[]): Buffer {
  return renderBarChart({
    title: 'Overall Tracking — Weekly Focus',
    subtitle: 'Bars = weekly focus duration • Error bars = ±1σ of session lengths',
    labels: weeks.map(w => w.weekStartKey.slice(5)),
    data: weeks.map(w => w.totalMinutes),
    errorBars: weeks.map(w => w.stdDevMinutes),
    yAxisLabel: 'Focus minutes / week',
    color: '#5865f2',
  });
}

export function renderGlobalDailyActivityChart(entries: GlobalDailyEntry[]): Buffer {
  return renderBarChart({
    title: 'Global Daily Activity — Last 14 Days',
    subtitle: 'Total focus minutes across all users per day (UTC)',
    labels: entries.map(e => e.dateKey.slice(5)),
    data: entries.map(e => e.totalMinutes),
    yAxisLabel: 'Focus minutes',
    color: '#5865f2',
  });
}

export function renderGlobalDailyAvgSessionChart(entries: GlobalDailyEntry[]): Buffer {
  return renderBarChart({
    title: 'Global Daily Avg Session ± σ',
    subtitle: 'Bars = average session minutes • Error bars = ±1σ of session durations',
    labels: entries.map(e => e.dateKey.slice(5)),
    data: entries.map(e => Math.round(e.avgSessionMinutes * 10) / 10),
    errorBars: entries.map(e => Math.round(e.stdDevMinutes * 10) / 10),
    yAxisLabel: 'Minutes / session',
    color: '#5865f2',
  });
}

function roundRectPath(
  ctx: any,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function interpolateColor(a: number[], b: number[], t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  const mix = (i: number) => Math.round(a[i] + (b[i] - a[i]) * clamped);
  return `rgb(${mix(0)}, ${mix(1)}, ${mix(2)})`;
}

function completionRateColor(rate: number): string {
  const t = Math.max(0, Math.min(1, rate));
  // red (0%) -> yellow (50%) -> green (100%)
  if (t <= 0.5) return interpolateColor([237, 66, 69], [254, 231, 92], t / 0.5);
  return interpolateColor([254, 231, 92], [87, 242, 135], (t - 0.5) / 0.5);
}

export function renderCompletionHeatmap(data: CompletionHeatmapData): Buffer {
  const cell = 26;
  const gap = 5;
  const step = cell + gap;
  const gridX = 104;
  const gridY = 100;
  const weeks = data.weeks;
  const gridWidth = weeks * step - gap;
  const gridHeight = 7 * step - gap;
  const width = Math.max(860, gridX + gridWidth + 280);
  const height = Math.max(390, gridY + gridHeight + 80);

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = BG_COLOR;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = TEXT_COLOR;
  ctx.font = `bold 18px ${FONT_FAMILY}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('Completion Heat Map', 24, 28);

  ctx.fillStyle = MUTED_COLOR;
  ctx.font = `12px ${FONT_FAMILY}`;
  ctx.fillText(
    'Score = completed (1) + late/unfinished (0.5), divided by scheduled tasks per day',
    24,
    48
  );

  const weekdayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  ctx.font = `11px ${FONT_FAMILY}`;
  ctx.textAlign = 'right';
  for (let row = 0; row < 7; row++) {
    if (row !== 0 && row !== 2 && row !== 4 && row !== 6) continue;
    ctx.fillStyle = MUTED_COLOR;
    const y = gridY + row * step + cell / 2 + 4;
    ctx.fillText(weekdayLabels[row], gridX - 10, y);
  }

  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  ctx.textAlign = 'left';
  let lastMonth = -1;
  for (let col = 0; col < weeks; col++) {
    const day = data.days[col * 7];
    if (!day) continue;
    const month = parseInt(day.dateKey.slice(5, 7), 10) - 1;
    if (month !== lastMonth) {
      ctx.fillStyle = MUTED_COLOR;
      ctx.font = `11px ${FONT_FAMILY}`;
      ctx.fillText(monthNames[month] || '', gridX + col * step, gridY - 10);
      lastMonth = month;
    }
  }

  for (let i = 0; i < data.days.length; i++) {
    const day = data.days[i];
    const row = i % 7;
    const col = Math.floor(i / 7);
    const x = gridX + col * step;
    const y = gridY + row * step;

    if (day.future) {
      ctx.fillStyle = '#232428';
    } else if (day.rate === null) {
      ctx.fillStyle = '#2b2d31';
    } else {
      ctx.fillStyle = completionRateColor(day.rate);
    }

    roundRectPath(ctx, x, y, cell, cell, 5);
    ctx.fill();

    if (day.future || day.rate === null) {
      ctx.strokeStyle = '#3f4147';
      ctx.lineWidth = 1;
      roundRectPath(ctx, x + 0.5, y + 0.5, cell - 1, cell - 1, 5);
      ctx.stroke();
    }
  }

  // Legend on the right
  const legendX = gridX + gridWidth + 36;
  const legendY = gridY + 6;
  ctx.fillStyle = TEXT_COLOR;
  ctx.font = `bold 13px ${FONT_FAMILY}`;
  ctx.textAlign = 'left';
  ctx.fillText('Completion rate', legendX, legendY);

  const barSegments = 24;
  const barWidth = 8;
  for (let i = 0; i < barSegments; i++) {
    const t = i / (barSegments - 1);
    ctx.fillStyle = completionRateColor(t);
    ctx.fillRect(legendX + i * barWidth, legendY + 14, barWidth, 14);
  }
  ctx.fillStyle = MUTED_COLOR;
  ctx.font = `11px ${FONT_FAMILY}`;
  ctx.fillText('0%', legendX, legendY + 46);
  ctx.textAlign = 'center';
  ctx.fillText('50%', legendX + (barSegments * barWidth) / 2, legendY + 46);
  ctx.textAlign = 'right';
  ctx.fillText('100%', legendX + barSegments * barWidth, legendY + 46);

  ctx.textAlign = 'left';
  ctx.fillStyle = '#2b2d31';
  roundRectPath(ctx, legendX, legendY + 68, 18, 18, 4);
  ctx.fill();
  ctx.strokeStyle = '#3f4147';
  ctx.lineWidth = 1;
  roundRectPath(ctx, legendX + 0.5, legendY + 68.5, 17, 17, 4);
  ctx.stroke();
  ctx.fillStyle = MUTED_COLOR;
  ctx.font = `11px ${FONT_FAMILY}`;
  ctx.fillText('No scheduled tasks', legendX + 26, legendY + 82);

  if (data.averageRate !== null) {
    ctx.fillStyle = TEXT_COLOR;
    ctx.font = `13px ${FONT_FAMILY}`;
    ctx.fillText(
      `Average completion: ${Math.round(data.averageRate * 1000) / 10}% (${data.totalTasks} task${data.totalTasks === 1 ? '' : 's'})`,
      legendX,
      legendY + 120
    );
  }

  if (data.source === 'sessions') {
    ctx.fillStyle = MUTED_COLOR;
    ctx.font = `11px ${FONT_FAMILY}`;
    ctx.fillText('Based on session history (no calendar events).', legendX, legendY + 144);
  } else if (data.source === 'none') {
    ctx.fillStyle = MUTED_COLOR;
    ctx.font = `11px ${FONT_FAMILY}`;
    ctx.fillText('No scheduled tasks or sessions found.', legendX, legendY + 144);
  }

  // Footer hint
  ctx.fillStyle = MUTED_COLOR;
  ctx.font = `11px ${FONT_FAMILY}`;
  ctx.textAlign = 'left';
  ctx.fillText(`Last ${weeks} weeks • ${data.timezone}`, 24, height - 20);

  return canvas.toBuffer('image/png');
}
