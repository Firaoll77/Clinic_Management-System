import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import LoginPage from '../page';

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockLogin = jest.fn();
let mockSearchParamsValue = new URLSearchParams();

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
  }),
  useSearchParams: () => mockSearchParamsValue,
}));

jest.mock('next/image', () => ({
  __esModule: true,
  default: ({ alt, src, className }: React.ImgHTMLAttributes<HTMLImageElement> & { fill?: boolean; priority?: boolean }) => {
    // eslint-disable-next-line @next/next/no-img-element
    return <img alt={alt ?? ''} src={src} className={className} />;
  },
}));

jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    login: mockLogin,
    isAuthenticated: false,
    loading: false,
  }),
}));

describe('Staff Login Portal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    mockSearchParamsValue = new URLSearchParams();
  });

  it('renders accessible form controls, facility panel, and privacy note', () => {
    render(<LoginPage />);

    expect(screen.getByRole('heading', { name: /staff sign in/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/^staff id$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/remember my staff id on this workstation/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^sign in$/i })).toBeInTheDocument();
    expect(screen.getByAltText(/sunlit outpatient clinic reception counter and consultation corridor/i)).toBeInTheDocument();
    expect(screen.getByText(/sign out on shared workstations/i)).toBeInTheDocument();
  });

  it('shows inline validation errors on empty submit', () => {
    render(<LoginPage />);

    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    expect(screen.getByText(/enter your staff id\./i)).toBeInTheDocument();
    expect(screen.getByText(/enter your password\./i)).toBeInTheDocument();
    expect(mockLogin).not.toHaveBeenCalled();
  });

  it('toggles password visibility and opens IT recovery dialog', () => {
    render(<LoginPage />);

    const passwordInput = screen.getByLabelText(/^password$/i);
    expect(passwordInput).toHaveAttribute('type', 'password');

    fireEvent.click(screen.getByRole('button', { name: /show password/i }));
    expect(passwordInput).toHaveAttribute('type', 'text');

    fireEvent.click(screen.getByRole('button', { name: /forgot password\?/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/password & account recovery/i)).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('remembers workstation Staff ID without storing password and routes on login', async () => {
    mockLogin.mockResolvedValueOnce({ success: true });
    mockSearchParamsValue = new URLSearchParams('redirect=/dashboard/doctor');

    render(<LoginPage />);

    fireEvent.change(screen.getByLabelText(/^staff id$/i), {
      target: { value: 'doctor' },
    });
    fireEvent.change(screen.getByLabelText(/^password$/i), {
      target: { value: 'Doctor@123' },
    });
    fireEvent.click(screen.getByLabelText(/remember my staff id on this workstation/i));

    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => {
      expect(mockLogin).toHaveBeenCalledWith('doctor', 'Doctor@123');
      expect(mockPush).toHaveBeenCalledWith('/dashboard/doctor');
    });

    const stored = localStorage.getItem('clinic_remembered_workstation');
    expect(stored).toContain('"username":"doctor"');
    expect(stored).not.toContain('Doctor@123');
  });

  it('rejects external redirect URLs and falls back to /dashboard', async () => {
    mockLogin.mockResolvedValueOnce({ success: true });
    mockSearchParamsValue = new URLSearchParams('redirect=//evil.example.com');

    render(<LoginPage />);

    fireEvent.change(screen.getByLabelText(/^staff id$/i), {
      target: { value: 'nurse' },
    });
    fireEvent.change(screen.getByLabelText(/^password$/i), {
      target: { value: 'Nurse@123' },
    });

    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/dashboard');
    });
  });

  it('displays backend authentication error alert on failed login', async () => {
    mockLogin.mockResolvedValueOnce({
      success: false,
      error: 'Invalid username or password',
    });

    render(<LoginPage />);

    fireEvent.change(screen.getByLabelText(/^staff id$/i), {
      target: { value: 'doctor' },
    });
    fireEvent.change(screen.getByLabelText(/^password$/i), {
      target: { value: 'wrongpass' },
    });

    fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/invalid username or password/i);
    });
  });
});
