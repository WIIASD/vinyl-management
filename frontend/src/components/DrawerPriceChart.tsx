import { memo } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatUsd } from "../lib/format";

export interface DrawerPricePoint {
  date: string;
  label?: string;
  price: number;
}

interface DrawerPriceChartProps {
  data: DrawerPricePoint[];
  gradientId: string;
  strokeColor: string;
  referenceValue?: number | null;
  referenceLabel?: string;
  xDataKey?: "date" | "label";
  formatXAxis?: (value: string) => string;
  tooltipLabelFromDate?: boolean;
}

export const DrawerPriceChart = memo(function DrawerPriceChart({
  data,
  gradientId,
  strokeColor,
  referenceValue,
  referenceLabel,
  xDataKey = "date",
  formatXAxis,
  tooltipLabelFromDate = false,
}: DrawerPriceChartProps) {
  return (
    <div className="drawer-chart-surface h-48 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 6, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={strokeColor} stopOpacity={0.35} />
              <stop offset="95%" stopColor={strokeColor} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="#1e2536" />
          <XAxis
            dataKey={xDataKey}
            tick={{ fill: "#64748b", fontSize: 10 }}
            tickFormatter={formatXAxis}
            minTickGap={xDataKey === "label" ? 20 : 24}
          />
          <YAxis
            tick={{ fill: "#64748b", fontSize: 10 }}
            tickFormatter={(v) => `$${v}`}
            width={48}
            domain={["auto", "auto"]}
          />
          <Tooltip
            isAnimationActive={false}
            contentStyle={{
              backgroundColor: "#0f131b",
              borderColor: "#2a3347",
              borderRadius: 10,
              fontSize: 12,
            }}
            formatter={(val: number) => [formatUsd(val), "Lowest Price"]}
            labelFormatter={
              tooltipLabelFromDate
                ? (_, payload) => payload?.[0]?.payload?.date || ""
                : undefined
            }
          />
          {referenceValue !== undefined && referenceValue !== null && (
            <ReferenceLine
              y={referenceValue}
              stroke="#10b981"
              strokeDasharray="4 4"
              label={
                referenceLabel
                  ? {
                      value: referenceLabel,
                      fill: "#10b981",
                      fontSize: 10,
                      position: "insideTopRight",
                    }
                  : undefined
              }
            />
          )}
          <Area
            type="monotone"
            dataKey="price"
            stroke={strokeColor}
            strokeWidth={2}
            fill={`url(#${gradientId})`}
            dot={false}
            activeDot={{ r: 3 }}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
});
