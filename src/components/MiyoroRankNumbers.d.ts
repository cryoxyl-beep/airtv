import React from 'react';

export interface RankNumberProps {
  rank: number;
  height?: number;
  stroke?: string;
  fill?: string;
  strokeWidth?: number;
  className?: string;
  style?: React.CSSProperties;
}

export interface RankedItemProps {
  rank: number;
  posterWidth?: number;
  aspect?: number;
  children?: React.ReactNode;
  overlap?: number;
  numberScale?: number;
  stroke?: string;
  fill?: string;
  strokeWidth?: number;
  className?: string;
  style?: React.CSSProperties;
}

export declare function RankNumber(props: RankNumberProps): React.ReactElement | null;
export declare function RankedItem(props: RankedItemProps): React.ReactElement | null;
export default RankNumber;
