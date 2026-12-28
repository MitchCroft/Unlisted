/** Source of the current time. Tests substitute a fixed or steppable clock. */
export interface Clock {
  now(): Date;
}
