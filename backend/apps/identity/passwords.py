from django.contrib.auth.hashers import check_password, make_password


def hash_password(raw_password):
    if not raw_password:
        raise ValueError("Password must not be empty.")
    return make_password(raw_password)


def verify_password(raw_password, encoded_password, setter=None):
    if not raw_password or not encoded_password:
        return False
    return check_password(raw_password, encoded_password, setter=setter)
