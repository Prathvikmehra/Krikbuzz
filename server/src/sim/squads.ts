/**
 * Fictional cricket squads and batting-order helper for simulated matches.
 * Uses invented names only and alternates who bats first based on game number.
 */
export interface SquadPlayer {
  name: string;
  isBowler: boolean;
}

export interface TeamSquad {
  teamName: string;
  players: SquadPlayer[];
  bowlers: string[];
}

const KALOL_KINGS: TeamSquad = {
  teamName: 'Kalol Kings',
  players: [
    { name: 'Aarav Patel', isBowler: false },
    { name: 'Devansh Shah', isBowler: false },
    { name: 'Kabir Mehta', isBowler: false },
    { name: 'Rohan Desai', isBowler: false },
    { name: 'Pranav Joshi', isBowler: false },
    { name: 'Vivaan Trivedi', isBowler: false },
    { name: 'Harshil Bhatt', isBowler: true },
    { name: 'Neel Solanki', isBowler: true },
    { name: 'Yash Parmar', isBowler: true },
    { name: 'Kunal Gohil', isBowler: true },
    { name: 'Tirth Jadeja', isBowler: true }
  ],
  bowlers: ['Harshil Bhatt', 'Neel Solanki', 'Yash Parmar', 'Kunal Gohil', 'Tirth Jadeja']
};

const SURAT_STRIKERS: TeamSquad = {
  teamName: 'Surat Strikers',
  players: [
    { name: 'Ishaan Modi', isBowler: false },
    { name: 'Naman Dave', isBowler: false },
    { name: 'Parth Vyas', isBowler: false },
    { name: 'Samarth Rana', isBowler: false },
    { name: 'Dhruv Panchal', isBowler: false },
    { name: 'Karan Chauhan', isBowler: false },
    { name: 'Meet Pandya', isBowler: true },
    { name: 'Arjun Thakkar', isBowler: true },
    { name: 'Vraj Soni', isBowler: true },
    { name: 'Omkar Rathod', isBowler: true },
    { name: 'Rishi Darji', isBowler: true }
  ],
  bowlers: ['Meet Pandya', 'Arjun Thakkar', 'Vraj Soni', 'Omkar Rathod', 'Rishi Darji']
};

const SQUADS: Record<string, TeamSquad> = {
  [KALOL_KINGS.teamName]: KALOL_KINGS,
  [SURAT_STRIKERS.teamName]: SURAT_STRIKERS
};

export function getSquad(teamName: string): TeamSquad {
  const squad = SQUADS[teamName];
  if (!squad) {
    throw new Error(`No squad configured for team: ${teamName}`);
  }
  return squad;
}

// Odd game numbers bat teamA first; even game numbers bat teamB first.
export function battingOrderForGame(
  teamA: string,
  teamB: string,
  gameNo: number
): { battingFirst: string; battingSecond: string } {
  if (gameNo % 2 === 1) {
    return { battingFirst: teamA, battingSecond: teamB };
  }
  return { battingFirst: teamB, battingSecond: teamA };
}
