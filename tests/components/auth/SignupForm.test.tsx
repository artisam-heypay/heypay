import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";

vi.mock("@/app/(auth)/actions", () => ({ signupAction: vi.fn(async () => ({})) }));

import { signupAction } from "@/app/(auth)/actions";
import { SignupForm } from "@/components/auth/SignupForm";

const google = () => screen.queryByRole("link", { name: "Continue with Google" });
const payer = () => screen.getByRole("radio", { name: /Payer/ });
const merchant = () => screen.getByRole("radio", { name: /Merchant/ });

/** Opens the page as someone who has picked a role, which everything else waits for. */
async function renderAsPayer(props: Partial<React.ComponentProps<typeof SignupForm>> = {}) {
  render(<SignupForm googleEnabled emailEnabled notice={null} {...props} />);
  await userEvent.click(payer());
}

describe("SignupForm", () => {
  it("picks no role for the person, and offers no way on until they have", async () => {
    render(<SignupForm googleEnabled emailEnabled notice={null} />);
    expect(payer()).not.toBeChecked();
    expect(merchant()).not.toBeChecked();
    expect(google()).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create account" })).not.toBeInTheDocument();
    expect(screen.getByText("Choose one to continue.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "I already have an account" })).toBeInTheDocument();

    await userEvent.click(merchant());
    expect(screen.queryByText("Choose one to continue.")).not.toBeInTheDocument();
    expect(google()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create account" })).toBeInTheDocument();
  });

  it("offers Google and email when both are set up", async () => {
    await renderAsPayer();
    expect(google()).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create account" })).toBeInTheDocument();
  });

  it("asks for a username of its own, next to the email", async () => {
    await renderAsPayer();
    const username = screen.getByLabelText(/^Username/);
    expect(username).toBeRequired();
    expect(username).toHaveAttribute("name", "username");
    expect(username).not.toBe(screen.getByLabelText("Email"));
  });

  it("sends Google the role the person picked", async () => {
    await renderAsPayer();
    expect(google()).toHaveAttribute("href", "/api/auth/google/start?role=PAYER");
    await userEvent.click(merchant());
    expect(google()).toHaveAttribute("href", "/api/auth/google/start?role=MERCHANT");
  });

  it("leaves the email fields out when no code could be emailed", async () => {
    await renderAsPayer({ emailEnabled: false });
    expect(google()).toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Username/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Password/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create account" })).not.toBeInTheDocument();
    expect(screen.queryByText(/or use your email/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("leaves Google out when it is not set up", async () => {
    await renderAsPayer({ googleEnabled: false });
    expect(google()).not.toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
  });

  it("says so when there is no way to sign up at all", () => {
    render(<SignupForm googleEnabled={false} emailEnabled={false} notice={null} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Sign-up is not available right now");
  });

  it("shows why a Google sign-in sent the person back", () => {
    render(
      <SignupForm googleEnabled emailEnabled={false} notice="Google sign-in was cancelled." />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Google sign-in was cancelled.");
  });

  it("keeps the email and username after a refusal, and points to Google when email is down", async () => {
    vi.mocked(signupAction).mockResolvedValueOnce({
      error: "We could not send the email. Please try again.",
      emailFailed: true,
      typed: { email: "ana@example.com", username: "ana" },
    });
    await renderAsPayer();
    await userEvent.type(screen.getByLabelText("Email"), "ana@example.com");
    await userEvent.type(screen.getByLabelText(/^Username/), "ana");
    await userEvent.type(screen.getByLabelText(/Password/), "supersecret1");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Or continue with Google, above.");
    expect(screen.getByLabelText("Email")).toHaveValue("ana@example.com");
    expect(screen.getByLabelText(/^Username/)).toHaveValue("ana");
    expect(screen.getByLabelText(/Password/)).toHaveValue("");
  });

  it("keeps the role picked after a refusal, on the page and in the next try", async () => {
    vi.mocked(signupAction).mockClear().mockResolvedValueOnce({ error: "That username is taken." });
    render(<SignupForm googleEnabled emailEnabled notice={null} />);
    await userEvent.click(merchant());
    const submit = async () => {
      await userEvent.clear(screen.getByLabelText("Email"));
      await userEvent.type(screen.getByLabelText("Email"), "shop@example.com");
      await userEvent.clear(screen.getByLabelText(/^Username/));
      await userEvent.type(screen.getByLabelText(/^Username/), "shop");
      await userEvent.type(screen.getByLabelText(/Password/), "supersecret1");
      await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    };
    await submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("That username is taken.");
    expect(merchant()).toBeChecked();
    expect(payer()).not.toBeChecked();

    await submit();
    const sent = vi.mocked(signupAction).mock.calls.map(([, form]) => form.get("role"));
    expect(sent).toEqual(["MERCHANT", "MERCHANT"]);
  });

  it("takes a role tapped before the page's code had loaded", () => {
    const page = document.body.appendChild(document.createElement("div"));
    const form = <SignupForm googleEnabled={false} emailEnabled notice={null} />;
    page.innerHTML = renderToString(form);
    page.querySelector<HTMLInputElement>("[value=MERCHANT]")!.checked = true;
    render(form, { container: page, hydrate: true });
    expect(merchant()).toBeChecked();
    expect(screen.getByRole("button", { name: "Create account" })).toBeInTheDocument();
    expect(page.querySelector("input[type=hidden][name=role]")).toHaveValue("MERCHANT");
  });

  it("holds the role still while the sign-up it was sent with is on its way", async () => {
    let answer = (_: object) => {};
    vi.mocked(signupAction).mockImplementationOnce(() => new Promise((done) => (answer = done)));
    await renderAsPayer();
    await userEvent.type(screen.getByLabelText("Email"), "ana@example.com");
    await userEvent.type(screen.getByLabelText(/^Username/), "ana");
    await userEvent.type(screen.getByLabelText(/Password/), "supersecret1");
    await userEvent.click(screen.getByRole("button", { name: "Create account" }));
    await screen.findByRole("button", { name: "Sending code…" });
    await userEvent.click(merchant());
    expect(payer()).toBeChecked();

    answer({ error: "That did not work." });
    await screen.findByText("That did not work.");
    await userEvent.click(merchant());
    expect(merchant()).toBeChecked();
  });
});
