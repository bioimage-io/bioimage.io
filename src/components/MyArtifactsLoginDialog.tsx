import React, { Fragment } from 'react';
import { Dialog, Transition } from '@headlessui/react';
import { RiLoginBoxLine } from 'react-icons/ri';
import { useNavigate } from 'react-router-dom';
import { requestLogin } from '../utils/loginRequest';

/**
 * Asks a visitor to log in before showing their artifacts.
 *
 * The header's Artifacts button is shown whether or not anyone is logged in,
 * and it opens `/my-artifacts` either way, so this one dialog covers both the
 * button and a link or bookmark opened while logged out.
 *
 * "Log in" goes through `requestLogin`, which runs the header's own login flow.
 * That flow remembers the page it was started from and returns to it, so a
 * visitor who logs in here lands on their artifacts without a second click.
 *
 * "Not now" leaves the page, because there is nothing on it to stay for.
 */
const MyArtifactsLoginDialog: React.FC = () => {
  const navigate = useNavigate();

  const leave = () => {
    // A visitor who clicked Artifacts on another page goes back to it. One who
    // opened the URL directly has nothing in this app to go back to.
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate('/');
  };

  return (
    <Transition.Root show as={Fragment} appear>
      <Dialog as="div" className="relative z-50" onClose={leave}>
        <Transition.Child
          as={Fragment}
          enter="ease-out duration-200"
          enterFrom="opacity-0"
          enterTo="opacity-100"
          leave="ease-in duration-150"
          leaveFrom="opacity-100"
          leaveTo="opacity-0"
        >
          <div className="fixed inset-0 bg-gray-900/40 backdrop-blur-sm" />
        </Transition.Child>

        <div className="fixed inset-0 overflow-y-auto">
          <div className="flex min-h-full items-center justify-center p-4">
            <Transition.Child
              as={Fragment}
              enter="ease-out duration-200"
              enterFrom="opacity-0 scale-95"
              enterTo="opacity-100 scale-100"
              leave="ease-in duration-150"
              leaveFrom="opacity-100 scale-100"
              leaveTo="opacity-0 scale-95"
            >
              <Dialog.Panel className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
                <div className="flex items-start gap-3">
                  <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-blue-50">
                    <RiLoginBoxLine className="h-5 w-5 text-blue-600" />
                  </div>
                  <div>
                    <Dialog.Title as="h3" className="text-base font-semibold text-gray-900">
                      Log in to see your artifacts
                    </Dialog.Title>
                    <p className="mt-2 text-sm text-gray-600">
                      This page lists the models, datasets and applications you uploaded or are
                      named on. Log in first, and you will come straight back here.
                    </p>
                  </div>
                </div>
                <div className="mt-6 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={leave}
                    className="rounded-lg px-4 py-2 text-sm font-medium text-gray-600 hover:bg-gray-100 transition-colors"
                  >
                    Not now
                  </button>
                  <button
                    type="button"
                    onClick={requestLogin}
                    className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-blue-700 transition-colors active:scale-[0.98]"
                  >
                    Log in
                  </button>
                </div>
              </Dialog.Panel>
            </Transition.Child>
          </div>
        </div>
      </Dialog>
    </Transition.Root>
  );
};

export default MyArtifactsLoginDialog;
