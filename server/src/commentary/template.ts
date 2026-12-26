/**
 * Deterministic single-ball commentary generator used as both baseline and LLM fallback.
 * Uses only fields present on the single delivery and picks among >=3 variants via seq % n.
 */
import { BallDto } from '../domain/types';

function pickVariant(seq: number, variants: readonly string[]): string {
  const index = Math.abs(seq) % variants.length;
  return variants[index];
}

function wicketTemplate(ball: BallDto): string {
  const over = `${ball.over}.${ball.delivery}`;
  const outPlayer = ball.playerOut ?? ball.batter;
  const bowler = ball.bowler;
  const kind = ball.wicketKind ?? 'caught';

  switch (kind) {
    case 'bowled':
      return pickVariant(ball.seq, [
        `WICKET! ${bowler} bowls ${outPlayer} right through the gate (${over}).`,
        `Bowled him! ${outPlayer} is dismissed as ${bowler} hits the stumps on ${over}.`,
        `Clean bowled! ${bowler} shatters the timber to send ${outPlayer} back on ${over}.`
      ]);
    case 'caught':
      return pickVariant(ball.seq, [
        `WICKET! ${outPlayer} is caught off ${bowler} on ${over}.`,
        `Caught! ${outPlayer} mistimes the stroke off ${bowler} and departs (${over}).`,
        `Gone! Sharp catch sends ${outPlayer} back off ${bowler} at ${over}.`
      ]);
    case 'lbw':
      return pickVariant(ball.seq, [
        `WICKET! ${outPlayer} is trapped lbw by ${bowler} on ${over}.`,
        `LBW! Plumb in front, ${outPlayer} is dismissed by ${bowler} (${over}).`,
        `Dead in front! Straight delivery from ${bowler} gets ${outPlayer} lbw at ${over}.`
      ]);
    case 'stumped':
      if (ball.extraType === 'wide') {
        return pickVariant(ball.seq, [
          `WICKET! Wide from ${bowler} and ${outPlayer} is stumped down leg (${over})!`,
          `Stumped off a wide! ${outPlayer} drags a foot out off ${bowler} on ${over}.`,
          `Gone off a wide! Sharp glovework sees ${outPlayer} stumped off ${bowler} (${over}).`
        ]);
      }
      return pickVariant(ball.seq, [
        `WICKET! ${outPlayer} is stumped sharply off ${bowler} on ${over}.`,
        `Stumped! ${outPlayer} beaten in flight by ${bowler} and dismissed (${over}).`,
        `Quick hands! ${outPlayer} loses balance and is stumped off ${bowler} at ${over}.`
      ]);
    case 'runout': {
      const prefix =
        ball.extraType === 'wide'
          ? 'Wide ball! '
          : ball.extraType === 'noball'
            ? 'No-ball! '
            : ball.extraType === 'bye'
              ? 'Bye! '
              : ball.extraType === 'legbye'
                ? 'Leg-bye! '
                : '';
      return pickVariant(ball.seq, [
        `${prefix}WICKET! Direct hit and ${outPlayer} is run out off ${bowler} (${over}).`,
        `${prefix}Run out! Mix-up in the middle sees ${outPlayer} depart off ${bowler} on ${over}.`,
        `${prefix}Short of the crease! ${outPlayer} is run out off ${bowler} at ${over}.`
      ]);
    }
  }
}

function extraTemplate(ball: BallDto): string {
  const over = `${ball.over}.${ball.delivery}`;
  const runs = ball.extraRuns;
  const runUnit = runs === 1 ? 'run' : 'runs';

  switch (ball.extraType) {
    case 'wide':
      return pickVariant(ball.seq, [
        `Wide from ${ball.bowler} to ${ball.batter}, ${runs} extra ${runUnit} (${over}).`,
        `Straying down leg! ${ball.bowler} sends down a wide for ${runs} ${runUnit} (${over}).`,
        `Too wide from ${ball.bowler} against ${ball.batter}, ${runs} ${runUnit} given (${over}).`
      ]);
    case 'noball':
      if (ball.runsBat === 4) {
        return pickVariant(ball.seq, [
          `FOUR off a no-ball! ${ball.batter} hammers ${ball.bowler} to the fence, ${ball.totalRuns} runs (${over}).`,
          `No-ball and FOUR! ${ball.batter} cashes in off ${ball.bowler} for ${ball.totalRuns} on ${over}.`,
          `Cracking FOUR from a ${ball.bowler} no-ball, ${ball.batter} grabs ${ball.totalRuns} (${over}).`
        ]);
      }
      if (ball.runsBat === 6) {
        return pickVariant(ball.seq, [
          `SIX off a no-ball! ${ball.batter} launches ${ball.bowler} cleanly over the fence, ${ball.totalRuns} (${over}).`,
          `No-ball and SIX! ${ball.batter} punishes ${ball.bowler} for ${ball.totalRuns} on ${over}.`,
          `Cleared it all off a no-ball! ${ball.batter} takes ${ball.totalRuns} off ${ball.bowler} (${over}).`
        ]);
      }
      if (ball.runsBat > 0) {
        return pickVariant(ball.seq, [
          `No-ball by ${ball.bowler}! ${ball.batter} takes ${ball.runsBat} off the bat, ${ball.totalRuns} runs (${over}).`,
          `Overstepped! ${ball.batter} scores ${ball.runsBat} off ${ball.bowler}'s no-ball for ${ball.totalRuns} (${over}).`,
          `Freebie off a no-ball! ${ball.batter} adds ${ball.runsBat} bat runs off ${ball.bowler} (${over}).`
        ]);
      }
      return pickVariant(ball.seq, [
        `No-ball from ${ball.bowler}! ${ball.batter} defends, 1 extra on ${over}.`,
        `Overstepped! ${ball.bowler} concedes a no-ball to ${ball.batter}, 1 extra (${over}).`,
        `Front-foot no-ball by ${ball.bowler} against ${ball.batter}, 1 extra at ${over}.`
      ]);
    case 'bye':
      return pickVariant(ball.seq, [
        `${runs} ${runs === 1 ? 'bye' : 'byes'} on ${over} as ${ball.batter} leaves ${ball.bowler}'s delivery.`,
        `Past the keeper! ${ball.batter} scampers ${runs} ${runs === 1 ? 'bye' : 'byes'} off ${ball.bowler} (${over}).`,
        `Sneaky ${runs} ${runs === 1 ? 'bye' : 'byes'} taken by ${ball.batter} off ${ball.bowler} at ${over}.`
      ]);
    case 'legbye':
      return pickVariant(ball.seq, [
        `${runs} leg-${runs === 1 ? 'bye' : 'byes'} off the pads as ${ball.batter} faces ${ball.bowler} (${over}).`,
        `Deflected off the thigh pad! ${ball.batter} steals ${runs} leg-${runs === 1 ? 'bye' : 'byes'} off ${ball.bowler} (${over}).`,
        `Leg-bye! ${ball.batter} crosses for ${runs} off ${ball.bowler} at ${over}.`
      ]);
    default:
      return `${over}: ${ball.batter} faces ${ball.bowler}.`;
  }
}

export function templateCommentary(ball: BallDto, _roster?: readonly string[]): string {
  const over = `${ball.over}.${ball.delivery}`;
  let text: string;

  if (ball.wicket) {
    text = wicketTemplate(ball);
  } else if (ball.extraType !== null) {
    text = extraTemplate(ball);
  } else {
    switch (ball.runsBat) {
      case 0:
        text = pickVariant(ball.seq, [
          `Dot ball on ${over}, ${ball.bowler} keeps ${ball.batter} quiet on a tight line.`,
          `Solid defence by ${ball.batter}, 0 runs off ${ball.bowler} (${over}).`,
          `Beaten outside off! Tight delivery from ${ball.bowler} to ${ball.batter} on ${over}.`
        ]);
        break;
      case 1:
        text = pickVariant(ball.seq, [
          `${ball.batter} nudges ${ball.bowler} into the gap for 1 run (${over}).`,
          `Rotated cleanly! ${ball.batter} picks up 1 off ${ball.bowler} on ${over}.`,
          `Tucked away by ${ball.batter} for 1 run off ${ball.bowler} (${over}).`
        ]);
        break;
      case 2:
        text = pickVariant(ball.seq, [
          `Crisp placement by ${ball.batter} for 2 runs off ${ball.bowler} (${over}).`,
          `Good running! ${ball.batter} comes back for 2 runs off ${ball.bowler} on ${over}.`,
          `Placed cleanly into the gap by ${ball.batter}, comfortable 2 runs off ${ball.bowler} (${over}).`
        ]);
        break;
      case 3:
        text = pickVariant(ball.seq, [
          `Great hustle! ${ball.batter} sends ${ball.bowler} through the gap for 3 runs (${over}).`,
          `Timed nicely by ${ball.batter}, sprinting through for 3 off ${ball.bowler} (${over}).`,
          `Cut off just inside the fence, ${ball.batter} takes 3 runs off ${ball.bowler} on ${over}.`
        ]);
        break;
      case 4:
        text = pickVariant(ball.seq, [
          `FOUR! ${ball.batter} cracks ${ball.bowler} cleanly to the boundary (${over}).`,
          `Cracking shot! ${ball.batter} dispatches ${ball.bowler} for FOUR on ${over}.`,
          `Pure timing from ${ball.batter}! Races away for FOUR off ${ball.bowler} (${over}).`
        ]);
        break;
      case 6:
        text = pickVariant(ball.seq, [
          `SIX! ${ball.batter} launches ${ball.bowler} high into the stands (${over})!`,
          `Massive hit! ${ball.batter} smokes ${ball.bowler} for SIX on ${over}.`,
          `Clean strike! ${ball.batter} sends ${ball.bowler} sailing over the boundary for SIX (${over}).`
        ]);
        break;
      default:
        text = pickVariant(ball.seq, [
          `${ball.batter} collects ${ball.runsBat} runs off ${ball.bowler} (${over}).`,
          `Busy cricket from ${ball.batter}, picking up ${ball.runsBat} runs off ${ball.bowler} on ${over}.`,
          `${ball.runsBat} runs scored by ${ball.batter} against ${ball.bowler} at ${over}.`
        ]);
        break;
    }
  }

  return text.replace(/\s+/g, ' ').trim().slice(0, 160);
}
