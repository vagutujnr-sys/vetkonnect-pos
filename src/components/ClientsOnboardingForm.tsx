"use client";

import { useState, type FormEvent } from "react";
import { LockKeyhole, PawPrint, Plus, Trash2 } from "lucide-react";
import { SEXES, SPECIES } from "@/lib/constants";
import { createClientsOnboardingRecords, lockClientsOnboardingAction } from "@/server/actions";

type OwnerForm = { fullName: string; mobile: string; email: string; address: string };
type PetForm = { id: number; name: string; species: string; breed: string; sex: string; dob: string; estimatedAge: string };

const emptyOwner: OwnerForm = { fullName: "", mobile: "", email: "", address: "" };

function createPet(id: number): PetForm {
  return { id, name: "", species: "Dog", breed: "", sex: "Unknown", dob: "", estimatedAge: "" };
}

export function ClientsOnboardingForm({
  organizationName,
  logoUrl,
  staffName,
  embedded = false,
  onClose,
}: {
  organizationName: string;
  logoUrl: string | null;
  staffName: string;
  embedded?: boolean;
  onClose?: () => void;
}) {
  const [owner, setOwner] = useState<OwnerForm>(emptyOwner);
  const [pets, setPets] = useState<PetForm[]>([createPet(1)]);
  const [nextPetId, setNextPetId] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  function updatePet(id: number, field: keyof Omit<PetForm, "id">, value: string) {
    setPets((current) => current.map((pet) => pet.id === id ? { ...pet, [field]: value } : pet));
  }

  const PageContainer = embedded ? "div" : "main";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSuccess("");
    setBusy(true);
    try {
      const result = await createClientsOnboardingRecords({
        owner,
        pets: pets.map((pet) => ({
          name: pet.name,
          species: pet.species,
          breed: pet.breed,
          sex: pet.sex,
          dob: pet.dob,
          estimatedAge: pet.estimatedAge,
        })),
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const ownerName = owner.fullName.trim();
      const petSummary = result.petNames.length === 1
        ? result.petNames[0]
        : `${result.petNames.slice(0, -1).join(", ")} and ${result.petNames[result.petNames.length - 1]}`;
      setSuccess(`${ownerName} and ${petSummary} have been registered at ${organizationName}.`);
      setOwner(emptyOwner);
      setPets([createPet(1)]);
      setNextPetId(2);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "Could not save these details. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PageContainer className={`client-onboarding-page${embedded ? " client-onboarding-embedded" : ""}`}>
      <header className="client-onboarding-topbar">
        <div className="client-onboarding-practice">
          <img className="client-onboarding-logo" src={logoUrl || "/vetkonnect-logo.png"} alt="" />
          <span><strong>{organizationName}</strong><small>Client registration</small></span>
        </div>
        {embedded ? (
          <div className="client-onboarding-actions">
            <button className="client-onboarding-lock" type="button" onClick={onClose}>Close</button>
            <form action={lockClientsOnboardingAction}>
              <button className="client-onboarding-lock" type="submit"><LockKeyhole size={17} /> Lock screen</button>
            </form>
          </div>
        ) : (
          <form action={lockClientsOnboardingAction}>
            <button className="client-onboarding-lock" type="submit"><LockKeyhole size={17} /> Lock screen</button>
          </form>
        )}
      </header>

      <section className="client-onboarding-content">
        <div className="client-onboarding-welcome">
          <span className="client-onboarding-welcome-icon"><PawPrint size={25} /></span>
          <div>
            <p className="client-onboarding-eyebrow">WELCOME TO {organizationName.toUpperCase()}</p>
            <h1>Let’s get to know you and your pets.</h1>
            <p>Please provide your details and information about each pet. A team member can help if you need anything.</p>
          </div>
        </div>

        <form className="client-onboarding-form" onSubmit={(event) => void submit(event)}>
          <section className="client-onboarding-section" aria-labelledby="client-details-title">
            <div className="client-onboarding-section-title">
              <span className="client-onboarding-step">1</span>
              <div><h2 id="client-details-title">Your details</h2><p>We’ll use these details to create your client profile.</p></div>
            </div>
            <div className="client-onboarding-fields">
              <label><span>Full name <b>*</b></span><input autoComplete="name" required maxLength={120} value={owner.fullName} onChange={(event) => setOwner({ ...owner, fullName: event.target.value })} /></label>
              <label><span>Phone number <b>*</b></span><input autoComplete="tel" type="tel" required minLength={7} maxLength={30} value={owner.mobile} onChange={(event) => setOwner({ ...owner, mobile: event.target.value })} /></label>
              <label><span>Email <small>Optional</small></span><input autoComplete="email" type="email" maxLength={254} value={owner.email} onChange={(event) => setOwner({ ...owner, email: event.target.value })} /></label>
              <label><span>Address <small>Optional</small></span><input autoComplete="street-address" maxLength={500} value={owner.address} onChange={(event) => setOwner({ ...owner, address: event.target.value })} /></label>
            </div>
          </section>

          <section className="client-onboarding-section" aria-labelledby="pet-details-title">
            <div className="client-onboarding-section-title client-onboarding-pet-heading">
              <span className="client-onboarding-step">2</span>
              <div><h2 id="pet-details-title">Your pets</h2><p>Add all pets you’d like registered with the practice.</p></div>
              <span className="client-onboarding-pet-count">{pets.length} {pets.length === 1 ? "pet" : "pets"}</span>
            </div>
            <div className="client-onboarding-pets">
              {pets.map((pet, index) => (
                <fieldset className="client-onboarding-pet" key={pet.id}>
                  <legend>Pet {index + 1}</legend>
                  {pets.length > 1 ? (
                    <button className="client-onboarding-remove-pet" type="button" aria-label={`Remove pet ${index + 1}`} onClick={() => setPets((current) => current.filter((item) => item.id !== pet.id))}>
                      <Trash2 size={17} />
                    </button>
                  ) : null}
                  <div className="client-onboarding-fields">
                    <label><span>Pet’s name <b>*</b></span><input required maxLength={80} value={pet.name} onChange={(event) => updatePet(pet.id, "name", event.target.value)} /></label>
                    <label><span>Species <b>*</b></span><select required value={pet.species} onChange={(event) => updatePet(pet.id, "species", event.target.value)}>{SPECIES.map((species) => <option key={species}>{species}</option>)}</select></label>
                    <label><span>Breed <small>Optional</small></span><input maxLength={120} value={pet.breed} onChange={(event) => updatePet(pet.id, "breed", event.target.value)} /></label>
                    <label><span>Sex <b>*</b></span><select required value={pet.sex} onChange={(event) => updatePet(pet.id, "sex", event.target.value)}>{SEXES.map((sex) => <option key={sex}>{sex}</option>)}</select></label>
                    <label><span>Date of birth <small>Optional</small></span><input type="date" max={new Date().toISOString().slice(0, 10)} value={pet.dob} onChange={(event) => updatePet(pet.id, "dob", event.target.value)} /></label>
                    <label><span>Age <small>Optional</small></span><input maxLength={80} placeholder="e.g. 3 years" value={pet.estimatedAge} onChange={(event) => updatePet(pet.id, "estimatedAge", event.target.value)} /></label>
                  </div>
                </fieldset>
              ))}
            </div>
            <button className="client-onboarding-add-pet" type="button" disabled={pets.length >= 8} onClick={() => {
              setPets((current) => [...current, createPet(nextPetId)]);
              setNextPetId((current) => current + 1);
            }}>
              <Plus size={18} /> Add another pet
            </button>
          </section>

          {error ? <p className="client-onboarding-message error" role="alert">{error}</p> : null}
          {success ? <p className="client-onboarding-message success" role="status">{success}</p> : null}
          <footer className="client-onboarding-submit">
            <span>Signed in as {staffName}</span>
            <button type="submit" disabled={busy}>{busy ? "Saving registration…" : "Save client and pets"}</button>
          </footer>
        </form>
      </section>
    </PageContainer>
  );
}
