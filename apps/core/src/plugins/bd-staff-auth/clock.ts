import { Injectable } from '@nestjs/common';

/** The time, for everything here that expires. Tests move it forward instead of waiting. */
@Injectable()
export class StaffClock {
    private offsetMs = 0;

    now(): Date {
        return new Date(Date.now() + this.offsetMs);
    }

    /** Tests only. */
    advance(ms: number) {
        this.offsetMs += ms;
    }
}
