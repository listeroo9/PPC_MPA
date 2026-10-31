export interface AuthUserResponse {
  id: string;
  email: string;
  name: string;
  role: "Admin" | "Staff";
  status: "active" | "inactive" | "suspended";
  mustChangePassword: boolean;
}

export interface TokenPairResponse {
  access: string;
  refresh: string;
  user?: AuthUserResponse;
}

export interface RefreshRequest {
  refresh: string;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: "admin" | "staff";
  status: "active" | "inactive" | "suspended";
  mustChangePassword: boolean;
}
