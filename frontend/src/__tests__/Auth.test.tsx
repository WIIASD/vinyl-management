import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoginScreen } from "../components/LoginScreen";
import { api } from "../lib/api";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LoginScreen", () => {
  it("validates empty input before submitting", async () => {
    const onSuccess = vi.fn();
    const loginSpy = vi.spyOn(api, "login");
    render(<LoginScreen passwordLoginEnabled onSuccess={onSuccess} />);

    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/enter both username and password/i);
    expect(loginSpy).not.toHaveBeenCalled();
  });

  it("submits credentials and calls onSuccess", async () => {
    const onSuccess = vi.fn();
    const status = {
      auth_enabled: true,
      authenticated: true,
      username: "admin",
      auth_method: "session",
      password_login_enabled: true,
      read_only: false,
      csrf_token: "csrf-123",
    };
    const loginSpy = vi.spyOn(api, "login").mockResolvedValue(status);
    render(<LoginScreen passwordLoginEnabled onSuccess={onSuccess} />);

    await userEvent.type(screen.getByLabelText(/username/i), "admin");
    await userEvent.type(screen.getByLabelText(/password/i), "secret");
    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => expect(loginSpy).toHaveBeenCalledWith("admin", "secret"));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith(status));
  });

  it("displays an error message when login fails", async () => {
    const onSuccess = vi.fn();
    vi.spyOn(api, "login").mockRejectedValue(new Error("Invalid username or password"));
    render(<LoginScreen passwordLoginEnabled onSuccess={onSuccess} />);

    await userEvent.type(screen.getByLabelText(/username/i), "admin");
    await userEvent.type(screen.getByLabelText(/password/i), "wrong");
    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/invalid username or password/i),
    );
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("shows proxy/token notice when password login is disabled", () => {
    render(<LoginScreen passwordLoginEnabled={false} onSuccess={vi.fn()} />);
    expect(screen.getByText(/password login is not enabled/i)).toBeInTheDocument();
  });
});
