import type { Task } from '#shared/tasks.ts';

/** สิ่งที่ policy รู้เกี่ยวกับ request (อ่านจาก URL และ header เท่านั้น ไม่ต้องรอ body มาครบ) */
export interface RequestInfo {
  task: Task | null;
  bodyBytes: number;
}

/** สิ่งที่ policy รู้เกี่ยวกับ server */
export interface ServerView {
  readonly id: string;
  readonly workers: number;
  readonly speed: number;
  /** จำนวน request ที่ LB ส่งไปแล้วแต่ยังไม่เสร็จ ค่านี้ LB นับเองจึงไม่มีวันเก่า */
  readonly inflight: number;
}

/** ทุกอัลกอริทึมทำหน้าที่เดียว คือรับ request แล้วตอบว่าส่งไป server ลำดับที่เท่าไหร่ */
export interface Policy {
  readonly name: string;
  pick(request: RequestInfo, servers: readonly ServerView[]): number;
}
