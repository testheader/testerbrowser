import { vrFlowStep, jiraFlowStep } from '../../renderer/flow-logic.js';

describe('vrFlowStep', () => {
  const base = { hasBaseline: true, hasResult: true, regionVisited: false, baselineSaved: false };
  it('rests on Compare with no baseline or no result', () => {
    expect(vrFlowStep({ ...base, hasBaseline: false })).toBe(0);
    expect(vrFlowStep({ ...base, hasResult: false })).toBe(0);
  });
  it('is on Review changes after a comparison', () => {
    expect(vrFlowStep(base)).toBe(1);
  });
  it('moves to Save / export once a region has been visited', () => {
    expect(vrFlowStep({ ...base, regionVisited: true })).toBe(3);
    expect(vrFlowStep({ ...base, regionVisited: true, baselineSaved: true })).toBe(3);
  });
});

describe('jiraFlowStep', () => {
  it('is on Connect when Jira is not configured', () => {
    expect(jiraFlowStep({ configured: false, bugFormOpen: false })).toBe(0);
  });
  it('is on Load ticket or report bug once configured with the form closed', () => {
    expect(jiraFlowStep({ configured: true, bugFormOpen: false })).toBe(1);
  });
  it('is on Attach evidence while the bug form is open', () => {
    expect(jiraFlowStep({ configured: true, bugFormOpen: true })).toBe(2);
  });
  it('unconfigured wins over a stale bug-form flag', () => {
    expect(jiraFlowStep({ configured: false, bugFormOpen: true })).toBe(0);
  });
});
