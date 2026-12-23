import bcrypt from 'bcryptjs'
import { AppError } from '../utils/errors'
import { signHostToken } from '../utils/tokens'
import {
  createHost,
  findHostByEmail,
  findHostById,
  listOwnedRoomsWithStats,
} from '../repositories/host.repository'

export interface RegisterHostInput {
  name: string
  email: string
  password: string
}

export interface LoginHostInput {
  email: string
  password: string
}

export interface HostProfile {
  id: string
  name: string
  email: string
  createdAt: string
}

const dummyPasswordHash = bcrypt.hash('splitroom-invalid-login-dummy-password', 12)

function toHostProfile(host: {
  id: string
  name: string
  email: string
  createdAt: string
}): HostProfile {
  return {
    id: host.id,
    name: host.name,
    email: host.email,
    createdAt: host.createdAt,
  }
}

export async function registerHost(
  input: RegisterHostInput,
): Promise<{ token: string; host: HostProfile }> {
  const email = input.email.trim().toLowerCase()
  if (await findHostByEmail(email)) {
    throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'An account already uses that email.')
  }

  const passwordHash = await bcrypt.hash(input.password, 12)
  const host = await createHost({
    name: input.name.trim(),
    email,
    passwordHash,
  })
  return {
    token: signHostToken({ hostId: host.id, email: host.email, name: host.name }),
    host: toHostProfile(host),
  }
}

export async function loginHost(
  input: LoginHostInput,
): Promise<{ token: string; host: HostProfile }> {
  const host = await findHostByEmail(input.email.trim().toLowerCase())
  const passwordHash = host ? host.passwordHash : await dummyPasswordHash
  const passwordMatches = await bcrypt.compare(input.password, passwordHash)
  if (!host || !passwordMatches) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.')
  }

  return {
    token: signHostToken({ hostId: host.id, email: host.email, name: host.name }),
    host: toHostProfile(host),
  }
}

export async function getHostProfileWithRooms(hostId: string): Promise<{
  host: HostProfile
  rooms: Awaited<ReturnType<typeof listOwnedRoomsWithStats>>
}> {
  const host = await findHostById(hostId)
  if (!host) {
    throw new AppError(401, 'HOST_NOT_FOUND', 'Host account is no longer available.')
  }
  const rooms = await listOwnedRoomsWithStats(host.id)
  return { host: toHostProfile(host), rooms }
}
