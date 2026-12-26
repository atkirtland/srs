import { State, createEmptyCard, fsrs } from "./vendor/ts-fsrs-5.2.3.js";
import { SCHEDULER_VERSION, validateOptions } from "./browser-core.js";
import { dayNumber, studyDayStart } from "./browser-v2.js";

// Synchronous scheduler boundary. State and archived settings retain their existing formats.
const schedulerAlgorithms = new Map([
  ["FSRS-6", createFSRSScheduler]
]);
export function createScheduler(settings) {
  const factory = schedulerAlgorithms.get(settings?.algorithm);
  if (!factory) throw Error(`Unsupported scheduler algorithm: ${settings?.algorithm}`);
  return factory(settings);
}
export function archiveFSRSSettings(settings) {
  // Daily allowances and preset labels do not affect an answer's calculation.
  const {new_cards_per_day, preset_id, ...parameters} = settings;
  return JSON.parse(JSON.stringify(parameters));
}
function createFSRSScheduler(settings) {
  // Snapshot arrays as well as scalars so callers cannot change a live adapter.
  const options = Object.fromEntries(Object.entries(settings).map(([key,value]) =>
    [key, Array.isArray(value) ? [...value] : value]));
  const engine = createFSRSEngine(options);
  return {
    version: SCHEDULER_VERSION,
    initialize({card, history = card.history, now = Date.now()}) {
      if (card.baseline) return {...card.baseline};
      const state = initialState({...card, history}, engine, now);
      if (card.scheduling) Object.assign(state, {
        reps: card.scheduling.reps, lapses: card.scheduling.lapses,
        scheduled_days: card.scheduling.ivl, queue: card.queue, anki_due: card.anki_due,
        learning_steps: Math.max(0, (card.card_type === 3 ? options.relearning_steps : options.learning_steps).length - card.scheduling.left % 1000)
      });
      return state;
    },
    nextState({card, state, manifest, now, rating}) {
      return nextFSRSState(card, state, options, engine, manifest, now, rating);
    },
    validateState,
    archiveSettings() { return archiveFSRSSettings(options); }
  };
}

function createFSRSEngine(options) {
  validateOptions(options,false);
  if (options.weights) {
    if (!options.parameter_policy) throw Error("Source Anki version is unconfirmed. Run desktop verification before rating.");
    if (![17, 19, 21].includes(options.weights.length) || options.weights.some(x => !Number.isFinite(x)))
      throw Error("Unsupported trained scheduler parameters");
  }
  const engine = fsrs({request_retention: options.desired_retention, maximum_interval: options.maximum_interval,
    enable_fuzz: false, w: options.weights,
    ...(options.learning_steps ? {learning_steps: options.learning_steps.map(x => `${x}m`)} : {}),
    ...(options.relearning_steps ? {relearning_steps: options.relearning_steps.map(x => `${x}m`)} : {})});
  // Anki permits initial stability below the bundled library's 0.1 floor.
  engine.init_stability = rating => engine.param.w[rating - 1];
  // The native short-term model prevents Hard from reducing stability too.
  engine.next_short_term_stability = (s, rating) => {
    const w = engine.param.w;
    const growth = Math.pow(s, -w[19]) * Math.exp(w[17] * (rating - 3 + w[18]));
    return Math.min(36500, Math.max(.001, s * (rating >= 2 ? Math.max(1, growth) : growth)));
  };
  return engine;
}
function nextFSRSState(card, current, options, engine, manifest, now, rating) {
  if (![1,2,3,4].includes(rating)) throw Error("Invalid rating");
  if (current.last_review !== undefined && now < current.last_review) throw Error("Device clock precedes last review");
  // Anki measures whole 24-hour periods back from the next cutoff, using
  // today's UTC offset. Counting historical local dates differs across DST.
  const clock = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {timeZone:manifest.timing.timezone,
    hour:"numeric", minute:"numeric", second:"numeric", hourCycle:"h23"})
    .formatToParts(new Date(now)).map(p => [p.type,p.value]));
  const sinceMidnight = +clock.hour * 3600 + +clock.minute * 60 + +clock.second;
  const untilRollover = (manifest.timing.rollover_hour * 3600 - sinceMidnight + 86400) % 86400 || 86400;
  const nextCutoff = Math.floor(now / 1000) + untilRollover;
  const elapsed = current.last_review === undefined ? 0 :
    Math.max(0, Math.floor((nextCutoff - Math.floor(current.last_review / 1000)) / 86400));
  const memories = [1,2,3,4].map(r => engine.next_state(current.state===State.New ? null : {stability:current.stability,difficulty:current.difficulty},elapsed,r));
  const interval = m => m.stability * engine.intervalModifier;
  const capped = (value,min=1) => Math.min(options.maximum_interval,Math.max(min,Math.round(value)));
  const memory = memories[rating-1];
  const state = {...current,stability:memory.stability,difficulty:memory.difficulty,elapsed_days:elapsed,
    last_review:now,reps:current.reps+1,lapses:current.lapses,queue:2,state:State.Review,
    learning_steps:0,remaining_steps:0};
  let seconds, remaining = 0;
  let days = capped(interval(memory));
  const relearning = current.state===State.Relearning || current.state===State.Review && rating===1;
  const steps = relearning ? options.relearning_steps || [10] : options.learning_steps || [1,10];
  if (current.state!==State.Review || rating===1) {
    const total=steps.length;
    const originalRemaining = current.state===State.New || current.state===State.Review ? total :
      current.remaining_steps ?? Math.max(0,total-current.learning_steps);
    const position=Math.max(0,Math.min(total-1,total-originalRemaining));
    if(rating===1 && total) {seconds=Math.trunc(steps[0]*60);remaining=total;}
    else if(rating===2 && total) {
      const delay=Math.trunc(steps[position]*60);
      seconds=position===0 ? total>1 ? Math.trunc((delay+Math.trunc(steps[1]*60))/2) : Math.min(Math.trunc(delay*1.5),delay+86400) : delay;
      if(seconds>86400)seconds=Math.round(seconds/86400)*86400;
      remaining=originalRemaining;
    } else if(rating===3 && position+1<total) {seconds=Math.trunc(steps[position+1]*60);remaining=total-position-1;}
    if(rating===4)days=capped(interval(memory),capped(interval(memories[2]))+1);
    if(seconds===undefined && rating!==4 && (total===0 || options.short_term_with_steps) && interval(memory)<.5) {
      seconds=Math.max(1,Math.trunc(interval(memory)*86400));remaining=originalRemaining;
    }
    if(current.state===State.Review && rating===1)state.lapses++;
  } else {
    const hard=capped(interval(memories[1]));
    const good=capped(interval(memories[2]),hard+1);
    const easy=capped(interval(memories[3]),good+1);
    days=[days,hard,good,easy][rating-1];
  }
  if(seconds!==undefined) {
    state.scheduled_secs=seconds;
    state.state=relearning?State.Relearning:State.Learning;
    state.scheduled_days=relearning ? rating===1?days:current.scheduled_days : 0;
    state.remaining_steps=remaining;state.learning_steps=Math.max(0,steps.length-remaining);
    state.due=now+seconds*1000;
    state.queue=state.due>=studyDayStart(dayNumber(now,manifest.timing)+1,manifest.timing)?3:1;
    if(state.queue===3) {
      state.anki_due=dayNumber(now,manifest.timing)+Math.max(1,Math.round(seconds/86400));
      state.due=studyDayStart(state.anki_due,manifest.timing);
    } else delete state.anki_due;
  } else {
    delete state.scheduled_secs;
    state.scheduled_days=days;state.anki_due=dayNumber(now,manifest.timing)+days;
    state.due=studyDayStart(state.anki_due,manifest.timing);
  }
  return state;
}
// Compatibility helpers for existing tests, legacy consumers and desktop verification.
export function schedulerV2(options) { return createFSRSEngine(options); }
export function nextStateV2(card, state, options, manifest, now, rating) {
  return createScheduler(options).nextState({card, state, manifest, now, rating});
}
  function scheduler(options) {
    validateOptions(options);
    return fsrs({ request_retention: options.desired_retention, maximum_interval: options.maximum_interval, enable_fuzz: false });
  }
  export function serialize(state) {
    const result = { ...state, due: state.due.getTime() };
    if (state.last_review) result.last_review = state.last_review.getTime();
    return result;
  }
  export function hydrate(state) {
    const result = { ...state, due: new Date(state.due) };
    if (state.last_review !== void 0) result.last_review = new Date(state.last_review);
    return result;
  }
  export function initialState(card, engine, now = Date.now()) {
    let state = createEmptyCard(new Date(now));
    if (card.queue === 0) return serialize(state);
    let count = 0;
    for (const event of [...card.history].sort((a, b) => a.review_time_ms - b.review_time_ms || a.id.localeCompare(b.id))) {
      if (![0, 1, 2, 3].includes(event.review_type) || ![1, 2, 3, 4].includes(event.rating)) continue;
      state = engine.next(state, new Date(event.review_time_ms), event.rating).card;
      count++;
    }
    if (!count || !Number.isFinite(card.due_ms)) throw Error(`Cannot initialize card ${card.id}: missing review history or due date`);
    state.due = new Date(card.due_ms);
    state.state = card.card_type === 3 ? State.Relearning : card.queue === 2 ? State.Review : State.Learning;
    return serialize(state);
  }
  export function validateState(state) {
    if (!state || ![0, 1, 2, 3].includes(state.state)) throw Error("Invalid scheduler state");
    for (const key of ["due", "stability", "difficulty", "elapsed_days", "scheduled_days", "reps", "lapses", "learning_steps"]) {
      if (!Number.isFinite(state[key]) || key !== "due" && state[key] < 0) throw Error(`Invalid state field ${key}`);
    }
    if (state.last_review !== void 0 && !Number.isFinite(state.last_review)) throw Error("Invalid last_review");
  }
