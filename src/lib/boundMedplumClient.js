// App-level protection against accidental use of the wrong Medplum account.
// Not a server authorization boundary; AccessPolicy must be enforced separately.
const denied = () => new Error("Medplum account verification required");
function matches(details, identity) {
  const expected = identity?.medplumBinding;
  const practitioner = "Practitioner/" + expected?.practitionerId;
  return Boolean(expected && ["admin", "therapist"].includes(identity.role) &&
    details?.project?.id === expected.projectId &&
    details.project.superAdmin !== true &&
    details?.membership?.id === expected.membershipId &&
    details.membership.project?.reference === "Project/" + expected.projectId &&
    details.membership.profile?.reference === practitioner &&
    details?.profile?.resourceType === "Practitioner" &&
    details.profile.id === expected.practitionerId &&
    (identity.role === "admin" || details.membership.admin !== true));
}

export function createBoundMedplumClient(raw, { getIdentity, getEpoch }) {
  // Pin the first authenticated integration scope to this document. A switch
  // or explicit lock requires a reload, so an old async workflow cannot
  // continue under the next account even if that account has its own binding.
  let pinnedEpoch;
  let signout;
  function scope(pin = false) {
    const identity = getIdentity();
    const epoch = getEpoch();
    if (!identity?.medplumBinding || !["admin", "therapist"].includes(identity.role) ||
        (pinnedEpoch !== undefined && pinnedEpoch !== epoch)) throw denied();
    if (pin) pinnedEpoch = epoch;
    return { identity, epoch };
  }
  function checkEpoch(epoch) {
    const current = scope();
    if (current.epoch !== epoch) throw denied();
    return current.identity;
  }
  function cached() {
    try {
      const { identity } = scope();
      return raw.isAuthenticated(0) && matches({
        project: raw.getProject(), membership: raw.getProjectMembership(), profile: raw.getProfile(),
      }, identity);
    } catch { return false; }
  }
  async function verify() {
    const { epoch } = scope(true);
    const token = raw.getAccessToken();
    if (!token || !raw.isAuthenticated(0)) throw denied();
    let details;
    try { details = await raw.get("auth/me", { cache: "no-cache" }); }
    catch { throw denied(); }
    if (raw.getAccessToken() !== token || !matches(details, checkEpoch(epoch))) throw denied();
    return { epoch, token };
  }
  async function perform(name, args) {
    const { epoch, token } = await verify();
    checkEpoch(epoch);
    if (raw.getAccessToken() !== token) throw denied();
    // Force fresh FHIR reads instead of replaying the SDK's previous cache.
    if (name === "search" || name === "searchResources") {
      args[2] = { ...args[2], cache: "no-cache" };
    }
    const result = await raw[name](...args);
    checkEpoch(epoch);
    if (raw.getAccessToken() !== token) throw denied();
    return result;
  }
  return Object.freeze({
    isAuthenticated: cached,
    getAccessToken: () => cached() ? raw.getAccessToken() : undefined,
    getProfile: () => cached() ? raw.getProfile() : undefined,
    search: (...args) => perform("search", args),
    searchResources: (...args) => perform("searchResources", args),
    createResource: (...args) => perform("createResource", args),
    updateResource: (...args) => perform("updateResource", args),
    createBinary: (...args) => perform("createBinary", args),
    signInWithRedirect: async (...args) => {
      scope(true);
      return raw.signInWithRedirect(...args);
    },
    processCode: async (...args) => {
      const { epoch } = scope(true);
      const result = await raw.processCode(...args);
      checkEpoch(epoch);
      await verify();
      return result;
    },
    signOut: () => {
      // Always permit logout even after the MedicalCare identity was locked.
      if (!signout) signout = Promise.resolve().then(() => raw.signOut()).finally(() => { signout = undefined; });
      return signout;
    },
  });
}
